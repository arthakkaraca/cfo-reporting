import "server-only";
// Bank & card bookkeeping: find what QuickBooks' feed parked in "uncategorized", suggest how to book each line
// (your rules, transfers, invoice/bill matches, the client's own history, then AI), and post only what a person approves.
// Every posted change is recorded with what it replaced, so it can be undone.
import { z } from "zod";
import { AccessError, requireCompany, requireConnectionManager, type Tenant } from "../access";
import { AccountingError } from "../accounting/errors";
import { connectionIdentity } from "../financial/service";
import { aiAvailable, aiSuggest, callModel } from "./ai";
import { AI_MAP_SYSTEM, aiMapMessage, parseAiMap } from "./ai-prompt";
import { finalSource, deferralReceipts, recognitionEntry, recognitionPlan, type RecognitionRow, applyClassDefaults, findDuplicates, integrationEntries, postedDuplicates, perSideTransfers, placeholderClass, profileSources, SOURCES, type ClientConfig, type Profile } from "./sources";
import { accuracyTest, suggestMapping, suggestWithFirm, type Accuracy, type Category, type FirmRule, type MapEntry } from "./categories";
import { defaultUncategorized, isBankish, itemsFrom, itemsFromWhere, learnHistory, normalizeDesc, openDocs, StaleItemError, toAccount, type Account, type BankItem } from "./bank";
import { qboClient, QboWriteError, type QboClient } from "./qbo-client";
import { compensate, execute, undoSteps, type Decision } from "./execute";
import { saveClientConfig, addCatalogAccount, addFirmRule, deleteFirmRule, ensureFirmLibrary, getMapping, listCategories, listFirmRules, saveCategory, saveMapping, saveSetupState, addRule, claimItem, claimScan, createAction, deleteRule, finishAction, finishScan, getAction, getItems, getSettings, listActions, listItems, listRules,
  markUndone, saveActionState, saveSettings, setItemStatus, upsertItems, type ActionRow, type Catalog, type ItemRow } from "./store";

type Obj = Record<string, unknown>;
const day = (d: Date) => d.toISOString().slice(0, 10);
const rid = (actionId: string, step: string) => `${actionId.replace(/-/g, "").slice(0, 24)}${step}`;
const daysAgo = (n: number) => day(new Date(Date.now() - n * 86400000));
const ref = (v: unknown) => (v && typeof v === "object" && typeof (v as { value?: unknown }).value === "string" ? (v as { value: string; name?: string }) : null);

export type BooksView = {
  company: { id: string; name: string }; canEdit: boolean; qboConnected: boolean; aiAvailable: boolean;
  settings: { uncategorizedIds: string[]; clearingAccountId: string | null; lookbackDays: number; aiEnabled: boolean; scannedAt: string | null; scanning: boolean; scanError: string | null; historyAt: string | null };
  catalog: Catalog | null;
  items: ItemRow[]; counts: { open: number; failed: number; dismissed: number };
  actions: ActionRow[]; rules: Awaited<ReturnType<typeof listRules>>;
  categories: Category[]; firmRules: FirmRule[]; mapping: MapEntry[];
  setup: { completedAt: string | null; accuracy: Accuracy | null };
  config: ClientConfig; profile: Profile | null; recognition: { checkedAt: string; rows: RecognitionRow[] } | null;
};

export async function getBooksView(tenant: Tenant, companyId: string): Promise<BooksView> {
  const company = await requireCompany(tenant, companyId);
  await ensureFirmLibrary(tenant.organizationId, tenant.userId);
  const [identity, s, items, dismissed, actions, rules, categories, firmRules, mapping] = await Promise.all([connectionIdentity(tenant, companyId), getSettings(tenant.organizationId, companyId),
    listItems(tenant.organizationId, companyId, ["open", "failed"]), listItems(tenant.organizationId, companyId, ["dismissed"], 500),
    listActions(tenant.organizationId, companyId), listRules(tenant.organizationId, companyId), listCategories(tenant.organizationId), listFirmRules(tenant.organizationId),
    getMapping(tenant.organizationId, companyId)]);
  const unc = s.uncategorizedIds ?? (s.catalog ? defaultUncategorized(s.catalog.accounts) : []);
  const scanning = !!s.scanStartedAt && Date.now() - Date.parse(s.scanStartedAt) < 10 * 60_000;
  return { company: { id: company.id, name: company.name }, canEdit: tenant.role !== "MEMBER", qboConnected: !!identity, aiAvailable: aiAvailable(),
    settings: { uncategorizedIds: unc, clearingAccountId: s.clearingAccountId, lookbackDays: s.lookbackDays, aiEnabled: s.aiEnabled, scannedAt: s.scannedAt, scanning, scanError: s.scanError, historyAt: s.historyAt },
    catalog: s.catalog, items: [...items, ...dismissed], counts: { open: items.filter(i => i.status === "open").length, failed: items.filter(i => i.status === "failed").length, dismissed: dismissed.length },
    actions, rules, categories, firmRules, mapping: [...mapping.values()], setup: { completedAt: s.setupCompletedAt, accuracy: s.accuracy }, config: s.config, profile: s.profile, recognition: s.recognition };
}

async function clientFor(tenant: Tenant, companyId: string): Promise<QboClient> {
  const identity = await connectionIdentity(tenant, companyId);
  if (!identity) throw new AccountingError(409, "qbo_not_connected", "Connect this company to QuickBooks first (Accounting → Companies).");
  return qboClient(tenant, companyId, identity.realmId);
}

// ---- scan ----
async function scan(tenant: Tenant, companyId: string): Promise<string> {
  const org = tenant.organizationId;
  if (!(await claimScan(org, companyId))) throw new AccountingError(409, "scan_running", "A check of QuickBooks is already running for this company. Wait a minute and refresh.");
  try {
    const q = await clientFor(tenant, companyId);
    const s = await getSettings(org, companyId);
    const company = await requireCompany(tenant, companyId);
    const [accRows, classRows, vendorRows, customerRows] = await Promise.all([q.query("select * from Account"), q.query("select * from Class").catch(() => []),
      q.query("select * from Vendor"), q.query("select * from Customer")]);
    const accounts = accRows.map(toAccount);
    const name = (r: Obj) => String(r.DisplayName ?? r.Name ?? "");
    const catalog: Catalog = { accounts, classes: classRows.map(c => ({ id: String(c.Id), name: String(c.FullyQualifiedName ?? c.Name ?? "") })),
      vendors: vendorRows.map(v => ({ id: String(v.Id), name: name(v) })), customers: customerRows.map(c => ({ id: String(c.Id), name: name(c) })) };
    const unc = new Set((s.uncategorizedIds ?? defaultUncategorized(accounts)).filter(id => accounts.some(a => a.id === id)));
    if (!unc.size) throw new AccountingError(409, "no_uncategorized", "No uncategorized account was found. Pick the account(s) your bank feed rules use under Settings.");
    // One pass over the last year serves both the queue (lookback window) and the history the suggestions learn from.
    const historyStale = !s.history || !s.historyAt || Date.now() - Date.parse(s.historyAt) > 7 * 86400000;
    const since = daysAgo(historyStale ? Math.max(365, s.lookbackDays) : s.lookbackDays);
    const [purchases, deposits] = await Promise.all([q.query(`select * from Purchase where TxnDate >= '${since}'`, 20000), q.query(`select * from Deposit where TxnDate >= '${since}'`, 20000)]);
    const from = daysAgo(s.lookbackDays);
    // Entries from integrations (Expensify, Rippling, Bill.com…) are final: they never enter the review queue.
    const items = [...itemsFrom("Purchase", purchases.filter(t => !finalSource(t, "Purchase")), accounts, unc), ...itemsFrom("Deposit", deposits.filter(t => !finalSource(t, "Deposit")), accounts, unc)].filter(i => i.date >= from);
    const history = historyStale ? learnHistory(purchases, deposits, accounts, unc) : s.history!;
    const feedAccounts = new Set([...purchases.map(p => ref(p.AccountRef)?.value), ...deposits.map(d => ref(d.DepositToAccountRef)?.value)]
      .filter((x): x is string => !!x && accounts.some(a => a.id === x && isBankish(a))));
    const [invRows, billRows] = await Promise.all([q.query("select * from Invoice where Balance > '0'").catch(() => []), q.query("select * from Bill where Balance > '0'").catch(() => [])]);
    const rules = await listRules(org, companyId);
    const clearingId = s.clearingAccountId && accounts.some(a => a.id === s.clearingAccountId && a.active) ? s.clearingAccountId : null;
    const [categories, firmRules, mapping] = await Promise.all([listCategories(org), listFirmRules(org), getMapping(org, companyId)]);
    const cfg = s.config;
    // Entries integrations already booked (to catch feed copies that would double them).
    let duplicates: Map<string, import("./bank").Suggestion> | undefined;
    let audit: { item: BankItem; suggestion: import("./bank").Suggestion }[] = [];
    // Every feed line is checked against entries already booked (by an integration, FlowFI or a person), never against Transfers.
    {
      const dupFrom = daysAgo(s.lookbackDays + 10);
      const [bps, jes, pays, ccps] = await Promise.all([q.query(`select * from BillPayment where TxnDate >= '${dupFrom}'`).catch(() => []), q.query(`select * from JournalEntry where TxnDate >= '${dupFrom}'`).catch(() => []),
        q.query(`select * from Payment where TxnDate >= '${dupFrom}'`).catch(() => []), q.query(`select * from CreditCardPayment where TxnDate >= '${dupFrom}'`).catch(() => [])]);
      const recentP = purchases.filter(p => String(p.TxnDate ?? "") >= dupFrom), recentD = deposits.filter(d => String(d.TxnDate ?? "") >= dupFrom);
      const entries = integrationEntries([{ type: "Purchase", rows: recentP }, { type: "Deposit", rows: recentD }, { type: "BillPayment", rows: bps }, { type: "JournalEntry", rows: jes }, { type: "Payment", rows: pays }, { type: "CreditCardPayment", rows: ccps }], accounts);
      duplicates = findDuplicates(items, entries);
      // Also audit what is already posted on accounts an integration books (e.g. a card Expensify books and the feed also brings in).
      // The audit of already-posted lines only compares with integrations' entries: two entries by people can be genuinely the same amount.
      const integ = entries.filter(e => e.source !== "manual" && e.source !== "flowfi");
      const auditAccounts = new Set(integ.map(e => e.accountId));
      audit = postedDuplicates([{ type: "Purchase", rows: recentP.filter(p => String(p.TxnDate ?? "") >= from) }, { type: "Deposit", rows: recentD.filter(d => String(d.TxnDate ?? "") >= from) }], accounts, integ, auditAccounts, itemsFromWhere);
    }
    const transfers = cfg.transferMode === "perSide" ? perSideTransfers(items, accounts, cfg).suggestions : undefined;
    const found = suggestWithFirm(items, { accounts, rules, history, clearingId, feedAccounts, invoices: openDocs(invRows, "CustomerRef"), bills: openDocs(billRows, "VendorRef"), firmRules, categories, mapping, transfers, duplicates });
    // Fee receipts that a schedule defers (ahead of everything except duplicates).
    for (const [k, v] of deferralReceipts(items, cfg, accounts)) if (found.get(k)?.kind !== "duplicate") found.set(k, v);
    // Accounts an integration books: only duplicates are suggested there.
    for (const it of items) if (cfg.ownedAccounts.includes(it.bankAccountId) && found.get(it.key)?.kind !== "duplicate") found.delete(it.key);
    // AI only for lines nothing else explains and that don't already have an AI suggestion (so each line is paid for once).
    let aiNote = "";
    if (s.aiEnabled && aiAvailable()) {
      const known = new Map((await listItems(org, companyId, ["open", "failed"])).map(r => [r.item.key, r.suggestion]));
      const need = items.filter(i => !found.has(i.key) && known.get(i.key)?.source !== "ai" && !s.config.ownedAccounts.includes(i.bankAccountId)).slice(0, 150);
      if (need.length) {
        const exclude = new Set([...unc, ...accounts.filter(a => a.type === "Accounts Receivable" || a.type === "Accounts Payable").map(a => a.id)]);
        const r = await aiSuggest(need, accounts, exclude, company.name);
        for (const [k, v] of r.suggestions) found.set(k, v);
        aiNote = r.error ? ` ${r.error}` : r.suggestions.size ? ` AI suggested ${r.suggestions.size} more.` : "";
      }
    }
    applyClassDefaults(items, found, cfg);
    await upsertItems(org, companyId, [...items.map(item => ({ item, suggestion: found.get(item.key) ?? null })), ...audit]);
    await finishScan(org, companyId, { error: null, history: historyStale ? history : undefined, catalog });
    const ready = items.filter(i => found.has(i.key)).length;
    return `Found ${items.length} uncategorized line${items.length === 1 ? "" : "s"} from the last ${s.lookbackDays} days; ${ready} have a suggestion.${audit.length ? ` Also found ${audit.length} posted entr${audit.length === 1 ? "y" : "ies"} that duplicate an integration's entry.` : ""}${aiNote}`;
  } catch (e) {
    const msg = e instanceof AccountingError || e instanceof AccessError ? e.message : "Checking QuickBooks failed. Try again in a minute.";
    await finishScan(org, companyId, { error: msg });
    throw e instanceof AccountingError || e instanceof AccessError ? e : new AccountingError(502, "scan_failed", msg);
  }
}

// ---- approve and post ----
const decision = z.object({
  id: z.string().uuid(), kind: z.enum(["categorize", "transfer", "invoice", "bill", "duplicate"]),
  accountId: z.string().max(40).optional(), classId: z.string().max(40).nullable().optional(), vendorId: z.string().max(40).nullable().optional(),
  invoiceId: z.string().max(40).optional(), customerId: z.string().max(40).optional(), billId: z.string().max(40).optional(), vendorRefId: z.string().max(40).optional(),
  remember: z.enum(["client", "firm"]).optional(), categoryId: z.string().uuid().optional(),
}).strict();


async function approve(tenant: Tenant, companyId: string, decisions: Decision[]): Promise<string> {
  requireConnectionManager(tenant);
  const org = tenant.organizationId;
  const q = await clientFor(tenant, companyId);
  const s = await getSettings(org, companyId);
  if (!s.catalog) throw new AccountingError(409, "not_scanned", "Check QuickBooks first.");
  const accounts = new Map(s.catalog.accounts.map(a => [a.id, a]));
  const unc = new Set(s.uncategorizedIds ?? defaultUncategorized(s.catalog.accounts));
  const closeDate = await q.bookCloseDate().catch(() => null);
  const rows = new Map((await getItems(org, companyId, decisions.map(d => d.id))).map(r => [r.id, r]));
  let ok = 0; const failed: string[] = [];
  for (const d of decisions) {
    const row = rows.get(d.id);
    if (!row || (row.status !== "open" && row.status !== "failed")) { failed.push("an item that was already handled"); continue; }
    const it = row.item;
    const label = `${it.date} ${it.description.slice(0, 40) || it.bankAccountName} ${it.amount.toFixed(2)}`;
    const problem = validate(d, it, accounts, unc, closeDate) ?? classProblem(d, s.config, s.catalog) ?? (d.kind === "duplicate" && row.suggestion?.kind !== "duplicate" ? "this line wasn't flagged as a duplicate" : null);
    if (problem) { await setItemStatus(org, companyId, [row.id], "failed", problem); failed.push(`${label}: ${problem}`); continue; }
    if (!(await claimItem(org, companyId, row.id))) { failed.push(`${label}: already being posted`); continue; }
    const plan = { item: it, decision: d };
    const actionId = await createAction(org, companyId, { itemId: row.id, kind: d.kind, plan, summary: summarize(d, it, accounts, s.catalog), approvedBy: tenant.userId });
    const state: Obj = {};
    try {
      await execute(q, actionId, d, it, unc, state, async () => saveActionState(org, actionId, state));
      await finishAction(org, actionId, "done", null);
      await setItemStatus(org, companyId, [row.id], "posted", null, ["posted"]);
      if (d.remember && d.kind === "categorize" && d.accountId) {
        const key = (normalizeDesc(it.description) || it.payeeName || "").toLowerCase();
        if (key && d.remember === "client") await addRule(org, companyId, { contains: key, direction: it.direction, bankAccountId: null, accountId: d.accountId, classId: d.classId ?? null }, tenant.userId);
        if (key && d.remember === "firm" && d.categoryId) await addFirmRule(org, { contains: key, direction: it.direction, categoryId: d.categoryId }, tenant.userId);
      }
      ok++;
    } catch (e) {
      const msg = e instanceof StaleItemError ? e.message : e instanceof QboWriteError ? `QuickBooks: ${e.message}` : e instanceof AccountingError ? e.message : "Posting failed.";
      await compensate(q, actionId, d, state).catch(() => {});
      await saveActionState(org, actionId, state).catch(() => {});
      await finishAction(org, actionId, "failed", msg);
      await setItemStatus(org, companyId, [row.id], "failed", msg, ["posted"]);
      failed.push(`${label}: ${msg}`);
    }
  }
  return `Posted ${ok} of ${decisions.length}.${failed.length ? ` Not posted: ${failed.slice(0, 3).join("; ")}${failed.length > 3 ? ` (+${failed.length - 3} more)` : ""}.` : ""}`;
}

function validate(d: Decision, it: BankItem, accounts: Map<string, Account>, unc: Set<string>, closeDate: string | null): string | null {
  if (closeDate && it.date <= closeDate) return `the books are closed through ${closeDate}`;
  if (d.kind === "categorize" || d.kind === "transfer") {
    const a = d.accountId ? accounts.get(d.accountId) : undefined;
    if (!a || !a.active) return "choose an active account";
    if (unc.has(a.id)) return "choose an account other than an uncategorized one";
    if (a.id === it.bankAccountId) return "a transaction can't be booked to its own bank or card account";
    if (a.type === "Accounts Receivable" || a.type === "Accounts Payable") return "match it to an invoice or bill instead of booking to A/R or A/P";
  }
  if (d.kind === "duplicate" && !it.singleLine) return "only a single-line feed entry can be removed as a duplicate";
  if (d.kind === "invoice" && (!d.invoiceId || !d.customerId || it.txnType !== "Deposit" || !it.singleLine)) return "this deposit can't be matched to an invoice";
  if (d.kind === "bill" && (!d.billId || !d.vendorRefId || it.txnType !== "Purchase" || !it.singleLine || it.direction !== "out")) return "this payment can't be matched to a bill";
  return null;
}
function classProblem(d: Decision, cfg: ClientConfig, cat: Catalog): string | null {
  if (!cfg.classRequired || (d.kind !== "categorize" && d.kind !== "transfer")) return null;
  const c = d.classId ? cat.classes.find(x => x.id === d.classId) : undefined;
  if (!c) return "this client requires a class on every line";
  if (placeholderClass(c.name)) return `"${c.name}" doesn't count as a class for this client`;
  return null;
}
function summarize(d: Decision, it: BankItem, accounts: Map<string, Account>, cat: Catalog): string {
  const money = `$${it.amount.toFixed(2)} ${it.direction === "in" ? "in to" : "out of"} ${it.bankAccountName} on ${it.date}`;
  if (d.kind === "categorize") return `${money} booked to ${accounts.get(d.accountId!)?.name ?? "?"}${d.classId ? ` (${cat.classes.find(c => c.id === d.classId)?.name ?? "class"})` : ""}`;
  if (d.kind === "transfer") return `${money} booked to ${accounts.get(d.accountId!)?.name ?? "?"}${d.classId ? ` (${cat.classes.find(c => c.id === d.classId)?.name ?? "class"})` : ""}`;
  if (d.kind === "duplicate") return `${money}: removed the bank feed's duplicate copy of an entry an integration had already booked`;
  if (d.kind === "invoice") return `${money} received as payment of an invoice from ${cat.customers.find(c => c.id === d.customerId)?.name ?? "customer"}`;
  return `${money} recorded as payment of a bill from ${cat.vendors.find(v => v.id === d.vendorRefId)?.name ?? "vendor"}`;
}
// ---- undo ----
async function undo(tenant: Tenant, companyId: string, actionId: string): Promise<string> {
  requireConnectionManager(tenant);
  const org = tenant.organizationId;
  const a = await getAction(org, companyId, actionId);
  if (!a || a.status !== "done") throw new AccountingError(409, "not_undoable", "Only a posted action can be undone.");
  const q = await clientFor(tenant, companyId);
  const closeDate = await q.bookCloseDate().catch(() => null);
  if (a.kind === "recognition") {
    const je = (a.state as { journalId?: string }).journalId;
    const plan = a.plan as { row: RecognitionRow };
    const closeD = await q.bookCloseDate().catch(() => null);
    if (closeD && plan.row.monthEnd <= closeD) throw new AccountingError(409, "closed", `The books are closed through ${closeD}; reopen the period in QuickBooks to undo this.`);
    if (!je) throw new AccountingError(409, "not_undoable", "This entry wasn't created, so there is nothing to undo.");
    const cur = await q.read("journalentry", je);
    await q.remove("journalentry", { Id: je, SyncToken: String(cur.SyncToken) }, rid(actionId, "rj"));
    await markUndone(org, actionId, tenant.userId);
    return "Undone. The recognition entry was deleted.";
  }
  const it = (a.plan as { item: BankItem }).item, d = (a.plan as { decision: Decision }).decision, st = a.state;
  if (closeDate && it.date <= closeDate) throw new AccountingError(409, "closed", `The books are closed through ${closeDate}; reopen the period in QuickBooks to undo this.`);
  const r = await undoSteps(q, actionId, a.kind as Decision["kind"], it, d, st);
  await markUndone(org, actionId, tenant.userId);
  if (a.itemId) await setItemStatus(org, companyId, [a.itemId], r.itemStatus, r.note, ["posted"]);
  return r.message;
}

// ---- actions ----
const input = z.discriminatedUnion("action", [
  z.object({ action: z.literal("scan") }).strict(),
  z.object({ action: z.literal("approve"), decisions: z.array(decision).min(1).max(50) }).strict(),
  z.object({ action: z.literal("dismiss"), ids: z.array(z.string().uuid()).min(1).max(500) }).strict(),
  z.object({ action: z.literal("restore"), ids: z.array(z.string().uuid()).min(1).max(500) }).strict(),
  z.object({ action: z.literal("undo"), actionId: z.string().uuid() }).strict(),
  z.object({ action: z.literal("deleteRule"), id: z.string().uuid() }).strict(),
  z.object({ action: z.literal("addRule"), contains: z.string().trim().min(2).max(80), direction: z.enum(["in", "out"]).nullable(), accountId: z.string().min(1).max(40), classId: z.string().max(40).nullable() }).strict(),
  z.object({ action: z.literal("saveSettings"), uncategorizedIds: z.array(z.string().max(40)).min(1).max(20).optional(), clearingAccountId: z.string().max(40).nullable().optional(),
    lookbackDays: z.union([z.literal(30), z.literal(60), z.literal(90), z.literal(180), z.literal(365)]).optional(), aiEnabled: z.boolean().optional() }).strict(),
  z.object({ action: z.literal("createClearing") }).strict(),
  z.object({ action: z.literal("suggestMapping") }).strict(),
  z.object({ action: z.literal("saveMapping"), entries: z.array(z.object({ categoryId: z.string().uuid(), accountId: z.string().max(40).nullable(), confirmed: z.boolean() }).strict()).min(1).max(300) }).strict(),
  z.object({ action: z.literal("runTest") }).strict(),
  z.object({ action: z.literal("profileSources") }).strict(),
  z.object({ action: z.literal("recognitionCheck") }).strict(),
  z.object({ action: z.literal("postRecognition"), rows: z.array(z.object({ deferralId: z.string().max(40), receiptId: z.string().max(40), month: z.string().regex(/^\d{4}-\d{2}$/) }).strict()).min(1).max(36) }).strict(),
  z.object({ action: z.literal("saveConfig"), config: z.object({
    sources: z.array(z.enum(["feed", "manual", ...SOURCES.map(x => x.key)] as [string, ...string[]])).max(20),
    ownedAccounts: z.array(z.string().max(40)).max(100), classRequired: z.boolean(), accountClasses: z.record(z.string().max(40), z.string().max(40)),
    transferMode: z.enum(["clearing", "perSide"]),
    interco: z.array(z.object({ payerClassId: z.string().max(40), payeeClassId: z.string().max(40), dueToAccountId: z.string().max(40), dueFromAccountId: z.string().max(40) }).strict()).max(100),
    deferrals: z.array(z.object({ id: z.string().min(1).max(40), name: z.string().trim().min(2).max(80), contains: z.string().trim().min(3).max(120), deferredAccountId: z.string().max(40),
      incomeAccountId: z.string().max(40), classId: z.string().max(40), months: z.number().int().min(1).max(36) }).strict()).max(50).default([]),
  }).strict() }).strict(),
  z.object({ action: z.literal("completeSetup"), done: z.boolean() }).strict(),
  z.object({ action: z.literal("saveCategory"), id: z.string().uuid().optional(), name: z.string().trim().min(2).max(80), kind: z.enum(["income", "cogs", "expense", "other", "balance"]),
    direction: z.enum(["in", "out", "both"]), line: z.string().trim().min(2).max(80), synonyms: z.array(z.string().trim().min(2).max(60)).max(30), active: z.boolean() }).strict(),
  z.object({ action: z.literal("addFirmRule"), contains: z.string().trim().min(2).max(80), direction: z.enum(["in", "out"]).nullable(), categoryId: z.string().uuid() }).strict(),
  z.object({ action: z.literal("deleteFirmRule"), id: z.string().uuid() }).strict(),
]);
export async function booksAction(tenant: Tenant, companyId: string, raw: unknown): Promise<BooksView & { message?: string }> {
  await requireCompany(tenant, companyId);
  const parsed = input.safeParse(raw);
  if (!parsed.success) throw new AccountingError(400, "invalid_request", "That request isn't valid.");
  const a = parsed.data, org = tenant.organizationId;
  let message: string;
  if (a.action === "scan") message = await scan(tenant, companyId);
  else if (a.action === "approve") message = await approve(tenant, companyId, a.decisions);
  else if (a.action === "undo") message = await undo(tenant, companyId, a.actionId);
  else if (a.action === "suggestMapping") message = await proposeMapping(tenant, companyId);
  else if (a.action === "runTest") message = await runAccuracyTest(tenant, companyId);
  else if (a.action === "profileSources") message = await verifySources(tenant, companyId);
  else if (a.action === "recognitionCheck") message = (await checkRecognition(tenant, companyId)).message;
  else if (a.action === "postRecognition") message = await postRecognition(tenant, companyId, a.rows);
  else {
    requireConnectionManager(tenant);
    if (a.action === "dismiss") message = `Dismissed ${await setItemStatus(org, companyId, a.ids, "dismissed", "Dismissed")}. They stay in uncategorized in QuickBooks.`;
    else if (a.action === "restore") message = `Moved ${await setItemStatus(org, companyId, a.ids, "open", null, ["dismissed"])} back to the queue.`;
    else if (a.action === "saveMapping") {
      const s = await getSettings(org, companyId);
      const known = new Set(s.catalog?.accounts.map(x => x.id) ?? []);
      if (a.entries.some(e => e.accountId && !known.has(e.accountId))) throw new AccountingError(400, "invalid_account", "Choose accounts from the list.");
      await saveMapping(org, companyId, a.entries.map(e => ({ ...e, source: "user" as const, confidence: 1, reason: "Set by you" })), false);
      message = `Mapping saved (${a.entries.length} categor${a.entries.length === 1 ? "y" : "ies"}).`;
    }
    else if (a.action === "saveConfig") {
      const s = await getSettings(org, companyId);
      if (!s.catalog) throw new AccountingError(409, "not_scanned", "Read QuickBooks first.");
      const accIds = new Set(s.catalog.accounts.map(x => x.id)), clsIds = new Set(s.catalog.classes.map(x => x.id));
      const c = a.config;
      const bad = [...c.ownedAccounts, ...Object.keys(c.accountClasses), ...c.interco.flatMap(i => [i.dueToAccountId, i.dueFromAccountId]), ...c.deferrals.flatMap(d => [d.deferredAccountId, d.incomeAccountId])].some(id => !accIds.has(id))
        || [...Object.values(c.accountClasses), ...c.interco.flatMap(i => [i.payerClassId, i.payeeClassId]), ...c.deferrals.map(d => d.classId)].some(id => !clsIds.has(id));
      if (bad) throw new AccountingError(400, "invalid_config", "Choose accounts and classes from the lists.");
      await saveClientConfig(org, companyId, { config: c as ClientConfig });
      message = "Client rules saved. They apply from the next check of QuickBooks.";
    }
    else if (a.action === "completeSetup") { await saveSetupState(org, companyId, { completed: a.done }); message = a.done ? "Setup marked complete. The review queue is ready." : "Setup reopened."; }
    else if (a.action === "saveCategory") { await saveCategory(org, a); message = a.id ? "Category updated for the whole firm." : "Category added for the whole firm. Map it for each client under Setup."; }
    else if (a.action === "addFirmRule") message = (await addFirmRule(org, a, tenant.userId)) ? "Firm rule added. It applies to every client from their next check." : "That rule already exists.";
    else if (a.action === "deleteFirmRule") { await deleteFirmRule(org, a.id); message = "Firm rule deleted."; }
    else if (a.action === "deleteRule") { await deleteRule(org, companyId, a.id); message = "Rule deleted. It applies from the next check of QuickBooks."; }
    else if (a.action === "addRule") {
      const s = await getSettings(org, companyId);
      if (!s.catalog?.accounts.some(x => x.id === a.accountId)) throw new AccountingError(400, "invalid_account", "Choose an account from the list.");
      await addRule(org, companyId, { contains: a.contains, direction: a.direction, bankAccountId: null, accountId: a.accountId, classId: a.classId }, tenant.userId);
      message = "Rule added. It applies from the next check of QuickBooks.";
    } else if (a.action === "saveSettings") {
      const s = await getSettings(org, companyId);
      const known = new Set(s.catalog?.accounts.map(x => x.id) ?? []);
      if (s.catalog && [...(a.uncategorizedIds ?? []), ...(a.clearingAccountId ? [a.clearingAccountId] : [])].some(id => !known.has(id))) throw new AccountingError(400, "invalid_account", "Choose accounts from the list.");
      await saveSettings(org, companyId, a);
      message = "Settings saved.";
    } else {
      const q = await clientFor(tenant, companyId);
      const existing = (await q.query("select * from Account where Name = 'Transfers in transit'")).map(toAccount)[0];
      const acc = existing ?? toAccount(await q.create("account", { Name: "Transfers in transit", AccountType: "Other Current Asset", AccountSubType: "OtherCurrentAssets",
        Description: "Clearing account for transfers and card payments between the business's own accounts; should net to zero." }, `clr${companyId.replace(/-/g, "").slice(0, 20)}`));
      await saveSettings(org, companyId, { clearingAccountId: acc.id });
      if (!existing) await addCatalogAccount(org, companyId, acc);
      message = existing ? "Using your existing \"Transfers in transit\" account." : "Created \"Transfers in transit\" in QuickBooks and set it as the transfer account.";
    }
  }
  return { ...(await getBooksView(tenant, companyId)), message };
}

// ---- setup: mapping and accuracy ----
async function proposeMapping(tenant: Tenant, companyId: string): Promise<string> {
  requireConnectionManager(tenant);
  const org = tenant.organizationId;
  const s = await getSettings(org, companyId);
  if (!s.catalog) throw new AccountingError(409, "not_scanned", "Read QuickBooks first (step 1), so the app knows this client's accounts and history.");
  const [categories, firmRules, current] = await Promise.all([listCategories(org), listFirmRules(org), getMapping(org, companyId)]);
  const unc = new Set(s.uncategorizedIds ?? defaultUncategorized(s.catalog.accounts));
  const proposed = suggestMapping(categories, s.catalog.accounts, s.history, firmRules, unc);
  let aiNote = "";
  const missing = categories.filter(c => c.active && !proposed.has(c.id) && !current.get(c.id)?.confirmed);
  if (missing.length && s.aiEnabled && aiAvailable()) {
    const accounts = s.catalog.accounts.filter(x => x.active && !unc.has(x.id) && !isBankish(x) && x.type !== "Accounts Receivable" && x.type !== "Accounts Payable");
    const r = await callModel(AI_MAP_SYSTEM, aiMapMessage(missing, accounts), 3000);
    if (r.error) aiNote = ` ${r.error}`;
    for (const [cid, v] of parseAiMap(r.text, new Set(missing.map(c => c.id)), accounts)) proposed.set(cid, { categoryId: cid, accountId: v.accountId, source: "ai", confirmed: false, confidence: 0.6, reason: v.reason });
  }
  await saveMapping(org, companyId, [...proposed.values()], true);
  const confirmedN = [...current.values()].filter(m => m.confirmed).length;
  return `Proposed accounts for ${proposed.size} of ${categories.filter(c => c.active).length} categories${confirmedN ? ` (your ${confirmedN} confirmed ones were kept)` : ""}. Review them and confirm.${aiNote}`;
}
async function runAccuracyTest(tenant: Tenant, companyId: string): Promise<string> {
  requireConnectionManager(tenant);
  const org = tenant.organizationId;
  const s = await getSettings(org, companyId);
  if (!s.catalog) throw new AccountingError(409, "not_scanned", "Read QuickBooks first (step 1).");
  const q = await clientFor(tenant, companyId);
  const since = daysAgo(365), testFrom = daysAgo(90), today = day(new Date());
  const [purchases, deposits] = await Promise.all([q.query(`select * from Purchase where TxnDate >= '${since}'`, 20000), q.query(`select * from Deposit where TxnDate >= '${since}'`, 20000)]);
  const accounts = s.catalog.accounts, unc = new Set(s.uncategorizedIds ?? defaultUncategorized(accounts));
  const [categories, firmRules, mapping, rules] = await Promise.all([listCategories(org), listFirmRules(org), getMapping(org, companyId), listRules(org, companyId)]);
  const r = accuracyTest(purchases, deposits, accounts, unc, testFrom, today, { rules, firmRules, categories, mapping, learn: (p, d) => learnHistory(p, d, accounts, unc) });
  await saveSetupState(org, companyId, { accuracy: r });
  if (!r.lines) return "No categorized bank or card lines in the last 90 days to test against.";
  return `Tested ${r.lines} lines from the last 90 days: ${r.suggested} got a suggestion, ${r.correct} matched how they were actually booked (${Math.round((r.correct / r.lines) * 100)}%).`;
}

/** Counts each source's fingerprints per bank and card account over the last 12 months. */
async function verifySources(tenant: Tenant, companyId: string): Promise<string> {
  requireConnectionManager(tenant);
  const org = tenant.organizationId;
  const s = await getSettings(org, companyId);
  if (!s.catalog) throw new AccountingError(409, "not_scanned", "Read QuickBooks first.");
  const q = await clientFor(tenant, companyId);
  const since = daysAgo(365);
  const types = ["Purchase", "Deposit", "BillPayment", "JournalEntry", "Transfer", "CreditCardPayment"];
  const rows = await Promise.all(types.map(t => q.query(`select * from ${t} where TxnDate >= '${since}'`, 20000).catch(() => [] as Record<string, unknown>[])));
  const profile = profileSources(types.map((type, i) => ({ type, rows: rows[i]! })), s.catalog.accounts, since);
  await saveClientConfig(org, companyId, { profile });
  const found = Object.entries(profile.totals).filter(([k]) => k !== "feed" && k !== "manual").map(([k, n]) => `${k} ${n}`);
  return `Checked ${Object.values(profile.totals).reduce((a, b) => a + (b ?? 0), 0)} entries on bank and card accounts over 12 months.${found.length ? ` Integrations found: ${found.join(", ")}.` : " No integration fingerprints found."}`;
}

// ---- deferred fee recognition ----
async function checkRecognition(tenant: Tenant, companyId: string): Promise<{ message: string; rows: RecognitionRow[]; q: QboClient }> {
  requireConnectionManager(tenant);
  const org = tenant.organizationId;
  const s = await getSettings(org, companyId);
  if (!s.config.deferrals.length) throw new AccountingError(409, "no_schedules", "Add a deferred fee schedule under Setup → Sources & client rules first.");
  const q = await clientFor(tenant, companyId);
  const since = daysAgo(400);
  const [deposits, journals] = await Promise.all([q.query(`select * from Deposit where TxnDate >= '${since}'`, 20000), q.query(`select * from JournalEntry where TxnDate >= '${since}'`, 20000)]);
  const rows = recognitionPlan(s.config.deferrals, deposits, journals, day(new Date()));
  await saveClientConfig(org, companyId, { recognition: { checkedAt: new Date().toISOString(), rows } });
  const missing = rows.filter(r => r.status === "missing" || r.status === "partial");
  return { q, rows, message: `Checked ${rows.length} month${rows.length === 1 ? "" : "s"} of recognition: ${rows.filter(r => r.status === "done").length} posted, ${missing.length} missing, ${rows.filter(r => r.status === "upcoming").length} not due yet.` };
}
async function postRecognition(tenant: Tenant, companyId: string, wanted: { deferralId: string; receiptId: string; month: string }[]): Promise<string> {
  const org = tenant.organizationId;
  const s = await getSettings(org, companyId);
  const { q, rows } = await checkRecognition(tenant, companyId); // fresh from QuickBooks, so nothing is posted twice
  const closeDate = await q.bookCloseDate().catch(() => null);
  let ok = 0; const skipped: string[] = [];
  for (const w of wanted) {
    const row = rows.find(r => r.deferralId === w.deferralId && r.receiptId === w.receiptId && r.month === w.month);
    const d = s.config.deferrals.find(x => x.id === w.deferralId);
    if (!row || !d) { skipped.push(`${w.month}: not found`); continue; }
    if (row.status === "done") { skipped.push(`${row.name} ${row.month}: already posted (${row.recognizedBy.join(", ")})`); continue; }
    if (row.status === "upcoming") { skipped.push(`${row.name} ${row.month}: not due until ${row.monthEnd}`); continue; }
    if (closeDate && row.monthEnd <= closeDate) { skipped.push(`${row.name} ${row.month}: books closed through ${closeDate}`); continue; }
    const actionId = await createAction(org, companyId, { itemId: null, kind: "recognition", plan: { row, deferral: d },
      summary: `${d.name}: recognized ${(row.amount - row.recognized).toFixed(2)} for ${row.month} (receipt of ${row.receiptAmount.toFixed(2)} on ${row.receiptDate})`, approvedBy: tenant.userId });
    try {
      const je = await q.create("journalentry", recognitionEntry(d, row), rid(actionId, "j"));
      await saveActionState(org, actionId, { journalId: String(je.Id) });
      await finishAction(org, actionId, "done", null); ok++;
    } catch (e) {
      const msg = e instanceof QboWriteError ? `QuickBooks: ${e.message}` : "Posting failed.";
      await finishAction(org, actionId, "failed", msg); skipped.push(`${row.name} ${row.month}: ${msg}`);
    }
  }
  await checkRecognition(tenant, companyId).catch(() => {});
  return `Posted ${ok} recognition entr${ok === 1 ? "y" : "ies"}.${skipped.length ? ` Skipped: ${skipped.slice(0, 4).join("; ")}${skipped.length > 4 ? ` (+${skipped.length - 4} more)` : ""}.` : ""}`;
}
