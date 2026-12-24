// How a client's books are made: which sources create entries (asked first, then verified from fingerprints),
// per-account roles, class defaults, inter-entity payments booked per side, and duplicates of integration entries. Pure.
import { isBankish, type Account, type BankItem, type Suggestion } from "./bank";

type Obj = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : "");
const num = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN);
const ref = (v: unknown) => (v && typeof v === "object" && typeof (v as { value?: unknown }).value === "string" ? (v as { value: string; name?: string }) : null);
const r2 = (n: number) => Math.round(n * 100) / 100;

export type SourceKey = "feed" | "expensify" | "rippling" | "gusto" | "adp" | "billcom" | "ramp" | "brex" | "a2x" | "flowfi" | "manual";
/** Sources a firm can say a client uses. Fingerprints are what each leaves on the QuickBooks entries it creates. */
export const SOURCES: { key: SourceKey; label: string; integration: boolean; test: (t: Obj, txnType: string) => boolean }[] = [
  { key: "expensify", label: "Expensify", integration: true, test: t => /imported from expensify|expensify\.com\/report/i.test(memo(t)) },
  { key: "rippling", label: "Rippling", integration: true, test: (t, ty) => /\[rippling\]/i.test(lineText(t)) || (ty === "JournalEntry" && /^\d{6} [0-9a-f]+ payroll$/i.test(str(t.DocNumber))) },
  { key: "gusto", label: "Gusto", integration: true, test: (t, ty) => ty === "JournalEntry" && /gusto/i.test(`${memo(t)} ${lineText(t)}`) },
  { key: "adp", label: "ADP", integration: true, test: (t, ty) => ty === "JournalEntry" && /\badp\b/i.test(`${memo(t)} ${lineText(t)}`) },
  { key: "billcom", label: "Bill.com", integration: true, test: t => /bill\.com|billcom/i.test(memo(t)) },
  { key: "ramp", label: "Ramp", integration: true, test: t => /\bramp\b/i.test(memo(t)) && /synced|ramp\.com|via ramp/i.test(memo(t)) },
  { key: "brex", label: "Brex", integration: true, test: t => /\bbrex\b/i.test(memo(t)) && /synced|brex\.com|via brex/i.test(memo(t)) },
  { key: "a2x", label: "A2X / Synder (e-commerce)", integration: true, test: t => /\ba2x\b|synder/i.test(`${memo(t)} ${str(t.DocNumber)}`) },
  { key: "flowfi", label: "FlowFI journal entries", integration: true, test: (t, ty) => ty === "JournalEntry" && /^flowfi/i.test(str(t.DocNumber)) },
];
export const SOURCE_LABEL: Record<SourceKey, string> = { feed: "Bank feed", manual: "Entered by hand", ...Object.fromEntries(SOURCES.map(s => [s.key, s.label])) } as Record<SourceKey, string>;
function memo(t: Obj) { return str(t.PrivateNote); }
function lineText(t: Obj) { return ((Array.isArray(t.Line) ? t.Line : []) as Obj[]).map(l => str(l.Description)).join(" "); }

/**
 * Where an entry came from. Integrations by fingerprint; otherwise the bank feed when it looks like one
 * (a bank-style description, entered within 10 days of the transaction and never edited), else by hand.
 */
export function detectSource(t: Obj, txnType: string): SourceKey {
  for (const s of SOURCES) if (s.test(t, txnType)) return s.key;
  const meta = (t.MetaData ?? {}) as { CreateTime?: string; LastUpdatedTime?: string };
  const created = Date.parse(meta.CreateTime ?? ""), updated = Date.parse(meta.LastUpdatedTime ?? ""), date = Date.parse(str(t.TxnDate));
  const lines = (Array.isArray(t.Line) ? t.Line : []) as Obj[];
  const bankish = /\b(ORIG CO NAME|PPD|CCD|POS|DEBIT|ACH|ONLINE TRANSFER|CHECKCARD|PURCHASE|WIRE|ZELLE|AUTOPAY|DES:)\b/.test(`${memo(t)} ${lineText(t)}`)
    || (lines.length === 1 && !!memo(t) && memo(t) === str(lines[0]!.Description));
  const prompt = Number.isFinite(created) && Number.isFinite(date) && created - date < 10 * 86400000;
  const untouched = !Number.isFinite(updated) || !Number.isFinite(created) || Math.abs(updated - created) < 120000;
  if ((txnType === "Purchase" || txnType === "Deposit" || txnType === "Transfer" || txnType === "CreditCardPayment") && bankish && prompt && untouched) return "feed";
  return "manual";
}

/** Bank / card accounts an entry moves money in, with the amount on that account. */
export function bankSides(t: Obj, txnType: string, bank: Set<string>): { accountId: string; amount: number; direction: "in" | "out" }[] {
  const out: { accountId: string; amount: number; direction: "in" | "out" }[] = [];
  const push = (id: string | undefined, amount: number, direction: "in" | "out") => { if (id && bank.has(id) && Number.isFinite(amount) && amount !== 0) out.push({ accountId: id, amount: r2(Math.abs(amount)), direction }); };
  const total = num(t.TotalAmt);
  if (txnType === "Purchase") push(ref(t.AccountRef)?.value, total, t.Credit === true ? "in" : "out");
  else if (txnType === "Deposit") push(ref(t.DepositToAccountRef)?.value, total, "in");
  else if (txnType === "BillPayment") { const p = (t.CheckPayment ?? t.CreditCardPayment) as Obj | undefined; push(ref(p?.BankAccountRef)?.value ?? ref(p?.CCAccountRef)?.value, total, "out"); }
  else if (txnType === "Transfer") { push(ref(t.FromAccountRef)?.value, num(t.Amount), "out"); push(ref(t.ToAccountRef)?.value, num(t.Amount), "in"); }
  else if (txnType === "CreditCardPayment") { push(ref(t.BankAccountRef)?.value, num(t.Amount), "out"); push(ref(t.CreditCardAccountRef)?.value, num(t.Amount), "in"); }
  else if (txnType === "Payment") push(ref(t.DepositToAccountRef)?.value, total, "in");
  else if (txnType === "JournalEntry") {
    // Net per account: a re-class that debits and credits the same bank account moves no money.
    const net = new Map<string, number>();
    for (const l of (Array.isArray(t.Line) ? t.Line : []) as Obj[]) {
      const d = (l.JournalEntryLineDetail ?? {}) as Obj; const id = ref(d.AccountRef)?.value;
      if (id) net.set(id, r2((net.get(id) ?? 0) + (d.PostingType === "Debit" ? 1 : -1) * num(l.Amount)));
    }
    for (const [id, v] of net) push(id, v, v > 0 ? "in" : "out");
  }
  return out;
}

export type Profile = { ranAt: string; since: string; accounts: { accountId: string; name: string; kind: "bank" | "card"; total: number; bySource: Partial<Record<SourceKey, number>> }[]; totals: Partial<Record<SourceKey, number>> };
/** Share of entries by source on each bank and card account (FlowFI-style re-class entries that net to zero on an account are not counted). */
export function profileSources(txns: { type: string; rows: Obj[] }[], accounts: Account[], since: string): Profile {
  const banks = accounts.filter(a => isBankish(a));
  const bank = new Set(banks.map(a => a.id));
  const per = new Map<string, Partial<Record<SourceKey, number>>>(), totals: Partial<Record<SourceKey, number>> = {};
  for (const { type, rows } of txns) for (const t of rows) {
    if (str(t.TxnDate) < since) continue;
    const src = detectSource(t, type);
    const sides = bankSides(t, type, bank);
    const net = new Map<string, number>();
    for (const s of sides) net.set(s.accountId, (net.get(s.accountId) ?? 0) + (s.direction === "in" ? s.amount : -s.amount));
    for (const [id, v] of net) {
      if (type === "JournalEntry" && Math.abs(v) < 0.005) continue; // re-class only
      const m = per.get(id) ?? {}; m[src] = (m[src] ?? 0) + 1; per.set(id, m);
      totals[src] = (totals[src] ?? 0) + 1;
    }
  }
  return { ranAt: new Date().toISOString(), since, totals,
    accounts: banks.map(a => { const m = per.get(a.id) ?? {}; return { accountId: a.id, name: a.name, kind: a.type === "Credit Card" ? "card" as const : "bank" as const, total: Object.values(m).reduce((x, y) => x + (y ?? 0), 0), bySource: m }; })
      .filter(a => a.total > 0).sort((x, y) => y.total - x.total) };
}

// ---- client configuration ----
export type Interco = { payerClassId: string; payeeClassId: string; dueToAccountId: string; dueFromAccountId: string };
export type ClientConfig = {
  sources: SourceKey[];                         // what the firm said this client uses
  ownedAccounts: string[];                      // bank/card accounts an integration books: match and check for duplicates only
  classRequired: boolean;
  accountClasses: Record<string, string>;       // bank/card account → default class
  transferMode: "clearing" | "perSide";
  interco: Interco[];
  deferrals: Deferral[];                        // fees received up front and recognized monthly
};
/** A fee received once (e.g. quarterly) that goes to a deferred account and is recognized evenly over `months` month-ends, starting with the receipt's month. */
export type Deferral = { id: string; name: string; contains: string; deferredAccountId: string; incomeAccountId: string; classId: string; months: number };
export const defaultConfig = (): ClientConfig => ({ sources: ["feed"], ownedAccounts: [], classRequired: false, accountClasses: {}, transferMode: "clearing", interco: [], deferrals: [] });

/** Due-to / due-from account pairs found in the chart: "<A> - Due to <B>" with "<B> - Due from <A>". */
export function detectIntercoAccounts(accounts: Account[]): { dueToAccountId: string; dueFromAccountId: string; payer: string; payee: string }[] {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9&]+/g, " ").trim();
  const to = accounts.filter(a => a.active).map(a => { const m = /^(.+?)\s*[-–:]\s*due to\s+(.+)$/i.exec(a.name); return m ? { a, payer: m[1]!.trim(), payee: m[2]!.trim() } : null; }).filter(Boolean) as { a: Account; payer: string; payee: string }[];
  const from = accounts.filter(a => a.active).map(a => { const m = /^(.+?)\s*[-–:]\s*due from\s+(.+)$/i.exec(a.name); return m ? { a, payee: m[1]!.trim(), payer: m[2]!.trim() } : null; }).filter(Boolean) as { a: Account; payer: string; payee: string }[];
  const out: { dueToAccountId: string; dueFromAccountId: string; payer: string; payee: string }[] = [];
  for (const t of to) { const f = from.find(x => norm(x.payer) === norm(t.payer) && norm(x.payee) === norm(t.payee)); if (f) out.push({ dueToAccountId: t.a.id, dueFromAccountId: f.a.id, payer: t.payer, payee: t.payee }); }
  return out;
}
/** Best-guess class for an entity name ("HB Mgmt" → "5 - HartBeat Ventures"): shared words or initials. */
export function guessClass(entity: string, classes: { id: string; name: string }[]): string | null {
  const words = (s: string) => s.toLowerCase().replace(/^\d+(\.\d+)?\s*-\s*/, "").replace(/[^a-z0-9& ]+/g, " ").split(/\s+/).filter(w => w.length > 1 && !["mgmt", "management", "group", "llc", "inc", "lp", "fund"].includes(w));
  const ew = words(entity); if (!ew.length) return null;
  let best: { id: string; score: number } | null = null;
  for (const c of classes) {
    const cw = words(c.name);
    // Initials also split camel case: "HartBeat Ventures" → "hbv".
    const initials = c.name.replace(/^\d+(\.\d+)?\s*-\s*/, "").split(/[^A-Za-z0-9&]+|(?=[A-Z][a-z])/).filter(Boolean).map(w => w[0]!.toLowerCase()).join("");
    const score = ew.filter(w => cw.includes(w) || cw.some(x => x.startsWith(w) && w.length >= 3)).length + (ew.some(w => w.length >= 2 && initials.startsWith(w)) ? 1 : 0);
    if (score > 0 && (!best || score > best.score)) best = { id: c.id, score };
  }
  return best?.id ?? null;
}

/**
 * Payments between two of the client's own accounts, booked per side with each account's class:
 * settle an open due-to/due-from pair when there is one; otherwise leave it for a person (expense on one side, revenue on the other).
 */
export function perSideTransfers(items: BankItem[], accounts: Account[], cfg: ClientConfig): { suggestions: Map<string, Suggestion>; needsYou: Map<string, string> } {
  const suggestions = new Map<string, Suggestion>(), needsYou = new Map<string, string>(), used = new Set<string>();
  const acc = new Map(accounts.map(a => [a.id, a]));
  const cls = (id: string) => cfg.accountClasses[id] ?? null;
  const days = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86400000;
  for (const o of items.filter(i => i.direction === "out").sort((a, b) => a.date.localeCompare(b.date))) {
    const cands = items.filter(i => i.direction === "in" && !used.has(i.key) && i.bankAccountId !== o.bankAccountId && i.amount === o.amount && days(i.date, o.date) <= 5);
    if (!cands.length) continue;
    const b = cands.sort((x, y) => days(x.date, o.date) - days(y.date, o.date))[0]!;
    used.add(o.key); used.add(b.key);
    const payer = cls(o.bankAccountId), payee = cls(b.bankAccountId);
    const pair = payer && payee ? cfg.interco.find(p => p.payerClassId === payer && p.payeeClassId === payee) : undefined;
    if (!pair) {
      const why = `Payment between ${o.bankAccountName} and ${b.bankAccountName}${!payer || !payee ? " (a bank account has no class set)" : " with no due-to/due-from pair"}: book as expense on one side and revenue on the other, or set up the pair.`;
      needsYou.set(o.key, why); needsYou.set(b.key, why); continue;
    }
    // The open-balance check only applies when the payer books to a balance-sheet account (an accrual being settled).
    const dueTo = acc.get(pair.dueToAccountId);
    const bs = !!dueTo && /Liability|Asset|Equity/.test(dueTo.type);
    const open = bs ? dueTo!.balance : undefined;
    const covered = open === undefined || Math.abs(open) >= o.amount - 0.005;
    const conf = covered ? 0.9 : 0.6;
    const note = covered ? "" : ` (more than the ${open!.toFixed(2)} open on it)`;
    suggestions.set(o.key, { kind: "transfer", accountId: pair.dueToAccountId, classId: payer, pairKey: b.key, confidence: conf, source: "transfer",
      reason: `${bs ? "Settles" : "Books to"} ${acc.get(pair.dueToAccountId)?.name ?? "the payer's account"}${note}; the other side is in ${b.bankAccountName}` });
    suggestions.set(b.key, { kind: "transfer", accountId: pair.dueFromAccountId, classId: payee, pairKey: o.key, confidence: conf, source: "transfer",
      reason: `${bs ? "Settles" : "Books to"} ${acc.get(pair.dueFromAccountId)?.name ?? "the receiver's account"}${note}; the other side is in ${o.bankAccountName}` });
  }
  // A line whose other side isn't in this scan (already booked, or not in yet): find the other bank account from its number in the memo.
  const banks = accounts.filter(a => a.active && (a.type === "Bank" || a.type === "Credit Card"));
  const last4 = (a: Account) => /\((\d{4})\)/.exec(a.name)?.[1] ?? null;
  for (const it of items) {
    if (used.has(it.key) || suggestions.has(it.key)) continue;
    const text = `${it.description} ${it.payeeName ?? ""}`;
    if (!/transfer|xfer|book transfer|online transfer/i.test(text)) continue;
    const refs = [...text.matchAll(/(?:X{2,}|\.\.\.|\*)\s?(\d{4})\b/gi)].map(m => m[1]!);
    const other = banks.find(a => a.id !== it.bankAccountId && last4(a) && refs.includes(last4(a)!));
    if (!other) continue;
    const mine = cls(it.bankAccountId), theirs = cls(other.id);
    const [payer, payee] = it.direction === "out" ? [mine, theirs] : [theirs, mine];
    const pair = payer && payee ? cfg.interco.find(p => p.payerClassId === payer && p.payeeClassId === payee) : undefined;
    if (!pair) { needsYou.set(it.key, `Payment between ${it.bankAccountName} and ${other.name}${!payer || !payee ? " (a bank account has no class set)" : " with no pair set up"}: book as expense on one side and revenue on the other, or set up the pair.`); continue; }
    const accountId = it.direction === "out" ? pair.dueToAccountId : pair.dueFromAccountId;
    suggestions.set(it.key, { kind: "transfer", accountId, classId: mine, confidence: 0.75, source: "transfer",
      reason: `Books to ${acc.get(accountId)?.name ?? "the pair's account"}; the memo names ${other.name}, whose side isn't in this scan (check it is booked to the matching account)` });
  }
  return { suggestions, needsYou };
}

export type IntegrationEntry = { type: string; id: string; source: SourceKey; accountId: string; amount: number; direction: "in" | "out"; date: string };
/**
 * Entries already booked to a bank/card account that a feed line could match: anything an integration, FlowFI or a person entered.
 * Bank-feed postings are left out (they are the feed's own lines), and so are Transfers: own-account payments are booked per side.
 */
export function integrationEntries(txns: { type: string; rows: Obj[] }[], accounts: Account[]): IntegrationEntry[] {
  const bank = new Set(accounts.filter(isBankish).map(a => a.id)); const out: IntegrationEntry[] = [];
  for (const { type, rows } of txns) for (const t of rows) {
    if (type === "Transfer") continue;
    const src = detectSource(t, type);
    if (src === "feed") continue;
    for (const s of bankSides(t, type, bank)) out.push({ type, id: str(t.Id), source: src, accountId: s.accountId, amount: s.amount, direction: s.direction, date: str(t.TxnDate) });
  }
  return out;
}
/** An uncategorized feed line that repeats an integration's entry on the same account (same amount and direction, within 7 days). */
export function findDuplicates(items: BankItem[], entries: IntegrationEntry[]): Map<string, Suggestion> {
  const out = new Map<string, Suggestion>(), used = new Set<string>();
  const days = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86400000;
  const self = new Set(items.map(i => `${i.txnType}:${i.txnId}`));
  for (const it of items) {
    const c = entries.filter(e => !self.has(`${e.type}:${e.id}`) && e.type !== "Transfer" && !used.has(`${e.type}:${e.id}:${e.accountId}`) && e.accountId === it.bankAccountId && e.direction === it.direction && Math.abs(e.amount - it.amount) < 0.005 && days(e.date, it.date) <= 7)
      .sort((a, b) => days(a.date, it.date) - days(b.date, it.date))[0];
    if (!c) continue;
    used.add(`${c.type}:${c.id}:${c.accountId}`);
    const byPerson = c.source === "manual";
    out.set(it.key, { kind: "duplicate", ofType: c.type, ofId: c.id, ofSource: c.source, confidence: byPerson ? 0.75 : 0.85, source: "duplicate",
      reason: `Matches ${c.type} ${c.id} for ${it.amount.toFixed(2)} on ${c.date} (${byPerson ? "entered by hand" : `from ${SOURCE_LABEL[c.source]}`}); this feed copy would double it` });
  }
  return out;
}

/** Fills the bank account's default class into suggestions that have none. */
export function applyClassDefaults(items: BankItem[], s: Map<string, Suggestion>, cfg: ClientConfig) {
  for (const it of items) {
    const x = s.get(it.key); const def = cfg.accountClasses[it.bankAccountId];
    if (!x || !def || (x.kind !== "categorize" && x.kind !== "transfer") || x.classId) continue;
    s.set(it.key, { ...x, classId: def });
  }
}
/** Classes that don't count as a class ("9 - Uncategorized"). */
export const placeholderClass = (name: string) => /uncategori[sz]ed|unassigned|^none$/i.test(name.replace(/^\d+(\.\d+)?\s*-\s*/, ""));

/**
 * Already-posted duplicates: entries the bank feed (or a person) added on an account where an integration also books,
 * repeating an integration entry (same account, amount and direction, within 7 days). Each becomes a review item.
 */
export function postedDuplicates(txns: { type: "Purchase" | "Deposit"; rows: Obj[] }[], accounts: Account[], entries: IntegrationEntry[], onAccounts: Set<string>, itemsFromWhere: (t: "Purchase" | "Deposit", rows: Obj[], accounts: Account[], pick: (id: string) => boolean) => BankItem[]):
  { item: BankItem; suggestion: Suggestion }[] {
  const out: { item: BankItem; suggestion: Suggestion }[] = [];
  const pl = (id: string) => !isBankish(accounts.find(a => a.id === id) ?? { type: "" } as Account);
  for (const { type, rows } of txns) {
    const copies = rows.filter(t => { const src = detectSource(t, type); return src === "feed" || src === "manual"; });
    const items = itemsFromWhere(type, copies, accounts, pl).filter(i => onAccounts.has(i.bankAccountId) && i.singleLine);
    for (const [key, sg] of findDuplicates(items, entries)) {
      const it = items.find(i => i.key === key)!;
      out.push({ item: { ...it, key: `dup:${it.key}` }, suggestion: { ...sg, reason: `${sg.reason}. Already posted to ${accounts.find(a => a.id === it.uncategorizedAccountId)?.name ?? "an account"}.` } });
    }
  }
  return out;
}

// ---- deferred fees ----
const textOf = (it: BankItem) => `${it.description} ${it.payeeName ?? ""}`.toLowerCase();
/** A receipt that matches a fee schedule goes to the schedule's deferred account and class. */
export function deferralReceipts(items: BankItem[], cfg: ClientConfig, accounts: Account[]): Map<string, Suggestion> {
  const out = new Map<string, Suggestion>();
  for (const it of items) {
    if (it.direction !== "in") continue;
    const d = cfg.deferrals.find(x => x.contains.trim() && textOf(it).includes(x.contains.trim().toLowerCase()));
    if (!d) continue;
    out.set(it.key, { kind: "categorize", accountId: d.deferredAccountId, classId: d.classId, confidence: 0.95, source: "rule",
      reason: `Fee schedule "${d.name}": deferred to ${accounts.find(a => a.id === d.deferredAccountId)?.name ?? "the deferred account"}, recognized over ${d.months} months` });
  }
  return out;
}
export type RecognitionRow = { deferralId: string; name: string; receiptType: string; receiptId: string; receiptDate: string; receiptAmount: number;
  month: string; monthEnd: string; amount: number; recognized: number; status: "done" | "missing" | "partial" | "upcoming"; recognizedBy: string[] };
const monthEnd = (ym: string) => { const [y, m] = ym.split("-").map(Number) as [number, number]; return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };
const addMonths = (ym: string, n: number) => { const [y, m] = ym.split("-").map(Number) as [number, number]; const d = new Date(Date.UTC(y, m - 1 + n, 1)); return d.toISOString().slice(0, 7); };
/**
 * For each receipt booked to a schedule's deferred account, the month-end recognition entries it needs (amount / months, the last
 * month taking the rounding), and how much was already moved from that deferred account to the income account in each month by any entry.
 */
export function recognitionPlan(deferrals: Deferral[], deposits: Obj[], journals: Obj[], today: string): RecognitionRow[] {
  const rows: RecognitionRow[] = [];
  // Recognized per (deferred, income, month): credit to income in a journal entry that also debits the deferred account.
  const done = new Map<string, { amount: number; docs: string[] }>();
  for (const je of journals) {
    const lines = (Array.isArray(je.Line) ? je.Line : []) as Obj[];
    const det = (l: Obj) => (l.JournalEntryLineDetail ?? {}) as Obj;
    for (const d of deferrals) {
      const debitsDeferred = lines.some(l => det(l).PostingType === "Debit" && ref(det(l).AccountRef)?.value === d.deferredAccountId);
      if (!debitsDeferred) continue;
      const credit = lines.filter(l => det(l).PostingType === "Credit" && ref(det(l).AccountRef)?.value === d.incomeAccountId).reduce((s2, l) => s2 + num(l.Amount), 0);
      if (!credit) continue;
      const k = `${d.id}|${str(je.TxnDate).slice(0, 7)}`;
      const e = done.get(k) ?? { amount: 0, docs: [] }; e.amount = r2(e.amount + credit); e.docs.push(str(je.DocNumber) || `JE ${str(je.Id)}`); done.set(k, e);
    }
  }
  const used = new Map<string, number>(); // recognized amounts are consumed by receipts in date order
  for (const d of deferrals) {
    const receipts = deposits.flatMap(t => ((Array.isArray(t.Line) ? t.Line : []) as Obj[])
      .filter(l => ref(((l.DepositLineDetail ?? {}) as Obj).AccountRef)?.value === d.deferredAccountId && num(l.Amount) > 0)
      .map(l => ({ id: str(t.Id), date: str(t.TxnDate), amount: r2(num(l.Amount)) }))).sort((a, b) => a.date.localeCompare(b.date));
    for (const r of receipts) {
      const months = Math.max(1, Math.min(36, Math.round(d.months)));
      const each = r2(r.amount / months);
      for (let i = 0; i < months; i++) {
        const ym = addMonths(r.date.slice(0, 7), i), amount = i === months - 1 ? r2(r.amount - each * (months - 1)) : each;
        const k = `${d.id}|${ym}`, avail = r2((done.get(k)?.amount ?? 0) - (used.get(k) ?? 0));
        const take = Math.max(0, Math.min(avail, amount)); used.set(k, r2((used.get(k) ?? 0) + take));
        const me = monthEnd(ym);
        const status = take >= amount - 0.05 ? "done" : me > today ? "upcoming" : take > 0 ? "partial" : "missing";
        rows.push({ deferralId: d.id, name: d.name, receiptType: "Deposit", receiptId: r.id, receiptDate: r.date, receiptAmount: r.amount, month: ym, monthEnd: me, amount, recognized: r2(take), status, recognizedBy: done.get(k)?.docs ?? [] });
      }
    }
  }
  return rows.sort((a, b) => b.month.localeCompare(a.month) || a.name.localeCompare(b.name));
}
/** The journal entry that recognizes one month. */
export function recognitionEntry(d: Deferral, row: RecognitionRow): Obj {
  const amount = r2(row.amount - row.recognized);
  const desc = `${d.name}: recognize 1/${d.months} of ${row.receiptAmount.toFixed(2)} received ${row.receiptDate}`;
  return { TxnDate: row.monthEnd, DocNumber: `CFO-${row.month.replace("-", "")}-${row.receiptId}`.slice(0, 21), PrivateNote: `${desc} (posted by CFO Reporting)`,
    Line: [
      { Amount: amount, DetailType: "JournalEntryLineDetail", Description: desc, JournalEntryLineDetail: { PostingType: "Debit", AccountRef: { value: d.deferredAccountId }, ClassRef: { value: d.classId } } },
      { Amount: amount, DetailType: "JournalEntryLineDetail", Description: desc, JournalEntryLineDetail: { PostingType: "Credit", AccountRef: { value: d.incomeAccountId }, ClassRef: { value: d.classId } } },
    ] };
}
/** Pairs "Deferred ... - X" accounts with "... Income - X" accounts by shared words. */
export function detectDeferrals(accounts: Account[]): { deferredAccountId: string; incomeAccountId: string; name: string }[] {
  const words = (s: string) => s.toLowerCase().replace(/x&/g, " ").replace(/[^a-z0-9& ]+/g, " ").split(/\s+/).filter(w => w.length > 1 && !["deferred", "mgmt", "management", "fees", "fee", "income", "revenue", "lp", "i", "ii", "x&"].includes(w));
  const deferred = accounts.filter(a => a.active && /deferred/i.test(a.name) && /liabilit/i.test(a.type));
  const income = accounts.filter(a => a.active && (a.type === "Income" || a.type === "Other Income") && !/interco/i.test(a.name));
  const out: { deferredAccountId: string; incomeAccountId: string; name: string }[] = [];
  for (const d of deferred) {
    const dw = words(d.name.split(/\s+-\s+/).pop() ?? d.name);
    const best = income.map(i => ({ i, score: words(i.name.split(/\s+-\s+/).pop() ?? i.name).filter(w => dw.some(x => x === w || x.startsWith(w) || w.startsWith(x))).length })).filter(x => x.score > 0).sort((a, b) => b.score - a.score)[0];
    if (best) out.push({ deferredAccountId: d.id, incomeAccountId: best.i.id, name: d.name.replace(/^deferred\s+(mgmt|management)?\s*fees?\s*-\s*/i, "") });
  }
  return out;
}

/** Entries an integration (Expensify, Rippling, Bill.com, FlowFI…) created are final: the app never recodes, matches or deletes them. */
export function finalSource(t: Obj, txnType: string): string | null {
  const src = detectSource(t, txnType);
  return src === "feed" || src === "manual" ? null : SOURCE_LABEL[src];
}
