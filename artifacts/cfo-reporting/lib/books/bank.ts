// Bank & card bookkeeping logic. Pure: QuickBooks JSON in, items / suggestions / change payloads out.
// Items are bank or card lines that QuickBooks' feed parked in an "uncategorized" account.
type Obj = Record<string, unknown>;
type Ref = { value: string; name?: string; type?: string };

export type Account = { id: string; name: string; fullName: string; type: string; subType: string | null; active: boolean; balance?: number };
export type Direction = "in" | "out";
export type BankItem = {
  key: string;                 // `${txnType}:${txnId}:${lineId}`
  txnType: "Purchase" | "Deposit"; txnId: string; lineId: string;
  date: string; amount: number; direction: Direction;
  bankAccountId: string; bankAccountName: string; bankKind: "bank" | "card";
  description: string; payeeId: string | null; payeeName: string | null; payeeType: string | null;
  uncategorizedAccountId: string; singleLine: boolean;
};
export type Suggestion =
  | { kind: "categorize"; accountId: string; classId?: string | null; vendorId?: string | null; confidence: number; source: "rule" | "firm" | "history" | "ai"; reason: string }
  | { kind: "transfer"; accountId: string; classId?: string | null; pairKey?: string; confidence: number; source: "transfer"; reason: string }
  | { kind: "duplicate"; ofType: string; ofId: string; ofSource: string; confidence: number; source: "duplicate"; reason: string }
  | { kind: "invoice"; invoiceId: string; customerId: string; docNumber: string | null; confidence: number; source: "match"; reason: string }
  | { kind: "bill"; billId: string; vendorId: string; docNumber: string | null; confidence: number; source: "match"; reason: string };
export type Rule = { id: string; contains: string; direction: Direction | null; bankAccountId: string | null; accountId: string; classId: string | null };
export type OpenDoc = { id: string; docNumber: string | null; partyId: string; partyName: string; balance: number; date: string };

const r2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN);
const ref = (v: unknown): Ref | null => (v && typeof v === "object" && typeof (v as Ref).value === "string" ? v as Ref : null);
const str = (v: unknown) => (typeof v === "string" ? v : "");

export function toAccount(a: Obj): Account {
  const bal = num(a.CurrentBalance);
  return { id: str(a.Id), name: str(a.Name), fullName: str(a.FullyQualifiedName) || str(a.Name), type: str(a.AccountType), subType: str(a.AccountSubType) || null, active: a.Active !== false,
    ...(Number.isFinite(bal) ? { balance: bal } : {}) };
}
export const isBankish = (a: Account) => a.type === "Bank" || a.type === "Credit Card";
export const UNCATEGORIZED = /uncategori[sz]ed|ask my accountant|suspense/i;
export const defaultUncategorized = (accounts: Account[]) => accounts.filter(a => a.active && UNCATEGORIZED.test(a.name) && !isBankish(a)).map(a => a.id);

/** Bank/card items: lines of Purchases and Deposits that sit in one of the uncategorized accounts. */
export function itemsFrom(txnType: "Purchase" | "Deposit", txns: Obj[], accounts: Account[], uncategorized: Set<string>): BankItem[] {
  return itemsFromWhere(txnType, txns, accounts, id => uncategorized.has(id));
}
/** Bank/card lines whose account passes the test (the account is kept in uncategorizedAccountId). */
export function itemsFromWhere(txnType: "Purchase" | "Deposit", txns: Obj[], accounts: Account[], pick: (accountId: string) => boolean): BankItem[] {
  const byId = new Map(accounts.map(a => [a.id, a]));
  const out: BankItem[] = [];
  for (const t of txns) {
    const bankRef = ref(txnType === "Purchase" ? t.AccountRef : t.DepositToAccountRef);
    const bank = bankRef ? byId.get(bankRef.value) : undefined;
    if (!bank || !isBankish(bank)) continue;
    const lines = (Array.isArray(t.Line) ? t.Line : []) as Obj[];
    const real = lines.filter(l => l.DetailType === "AccountBasedExpenseLineDetail" || l.DetailType === "DepositLineDetail" || Array.isArray(l.LinkedTxn));
    const entity = ref(t.EntityRef);
    for (const l of lines) {
      const detail = (l.AccountBasedExpenseLineDetail ?? l.DepositLineDetail) as Obj | undefined;
      const acc = ref(detail?.AccountRef);
      if (!acc || !pick(acc.value)) continue;
      const amount = r2(Math.abs(num(l.Amount)));
      if (!Number.isFinite(amount) || amount === 0) continue;
      const credit = t.Credit === true;
      const direction: Direction = txnType === "Deposit" ? "in" : credit ? "in" : "out";
      const lineEntity = ref((detail as Obj | undefined)?.Entity);
      const payee = entity ?? lineEntity;
      const description = [str(l.Description), str(t.PrivateNote)].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(" · ") || payee?.name || "";
      out.push({ key: `${txnType}:${str(t.Id)}:${str(l.Id)}`, txnType, txnId: str(t.Id), lineId: str(l.Id), date: str(t.TxnDate), amount, direction,
        bankAccountId: bank.id, bankAccountName: bank.name, bankKind: bank.type === "Credit Card" ? "card" : "bank",
        description: description.slice(0, 500), payeeId: payee?.value ?? null, payeeName: payee?.name ?? null, payeeType: payee?.type ?? null,
        uncategorizedAccountId: acc.value, singleLine: real.length === 1 });
    }
  }
  return out;
}

// ---- description normalization and history ----
const NOISE = new Set(["POS", "DEBIT", "CREDIT", "CARD", "PURCHASE", "PURCHASES", "CHECKCARD", "CHK", "ACH", "WEB", "ID", "PPD", "CCD", "ONLINE", "RECURRING", "AUTHORIZED", "ON", "AT",
  "THE", "INC", "LLC", "CO", "CORP", "COM", "WWW", "HTTPS", "HTTP", "USA", "US", "TRANSACTION", "VISA", "MC", "MASTERCARD", "SQ", "TST", "PAYPAL", "SP", "PMT", "WITHDRAWAL", "DEPOSIT", "ORIG", "DES", "INDN", "CO ID", "IN", "OF", "FOR", "XX", "XXXX"]);
export function normalizeDesc(s: string): string {
  const tokens = s.toUpperCase().replace(/\*/g, " ").replace(/[^A-Z0-9& ]+/g, " ").split(/\s+/)
    .filter(t => t.length >= 2 && !/\d/.test(t) && !NOISE.has(t));
  return tokens.slice(0, 3).join(" ");
}
type Counts = Record<string, number>;
export type HistoryModel = { byPayee: Record<string, Counts>; byDesc: Record<string, Counts>; descPayee: Record<string, Counts>; classByPayee?: Record<string, Counts>; classByDesc?: Record<string, Counts> };
/** Learns which account each payee / description pattern goes to from already-categorized bank and card lines. */
export function learnHistory(purchases: Obj[], deposits: Obj[], accounts: Account[], uncategorized: Set<string>): HistoryModel {
  const byId = new Map(accounts.map(a => [a.id, a]));
  const m: HistoryModel = { byPayee: {}, byDesc: {}, descPayee: {}, classByPayee: {}, classByDesc: {} };
  const add = (bucket: Record<string, Counts>, key: string, val: string) => { if (!key) return; (bucket[key] ??= {})[val] = (bucket[key]![val] ?? 0) + 1; };
  const scan = (txnType: "Purchase" | "Deposit", txns: Obj[]) => {
    for (const t of txns) {
      const bankRef = ref(txnType === "Purchase" ? t.AccountRef : t.DepositToAccountRef);
      const bank = bankRef ? byId.get(bankRef.value) : undefined;
      if (!bank || !isBankish(bank)) continue;
      const dir = txnType === "Deposit" || t.Credit === true ? "in" : "out";
      const entity = ref(t.EntityRef);
      for (const l of (Array.isArray(t.Line) ? t.Line : []) as Obj[]) {
        const d = (l.AccountBasedExpenseLineDetail ?? l.DepositLineDetail) as Obj | undefined;
        const acc = ref(d?.AccountRef);
        if (!acc || uncategorized.has(acc.value)) continue;
        const payee = entity ?? ref(d?.Entity);
        const desc = normalizeDesc(`${str(l.Description)} ${str(t.PrivateNote)}`) || normalizeDesc(payee?.name ?? "");
        if (payee) add(m.byPayee, `${dir}|${payee.value}`, acc.value);
        add(m.byDesc, `${dir}|${desc}`, acc.value);
        if (payee && desc && payee.type !== "Customer") add(m.descPayee, `${dir}|${desc}`, payee.value);
        const cls = ref(d?.ClassRef);
        if (cls) { if (payee) add(m.classByPayee!, `${dir}|${payee.value}`, cls.value); add(m.classByDesc!, `${dir}|${desc}`, cls.value); }
      }
    }
  };
  scan("Purchase", purchases); scan("Deposit", deposits);
  return m;
}
const top = (c: Counts | undefined) => {
  if (!c) return null;
  const total = Object.values(c).reduce((a, b) => a + b, 0);
  const [k, n] = Object.entries(c).sort((a, b) => b[1] - a[1])[0]!;
  return { value: k, n, total, share: n / total };
};
/** History-based suggestion: confidence grows with how often and how consistently the pattern was coded. */
export function fromHistory(it: BankItem, h: HistoryModel, accounts: Map<string, Account>): Suggestion | null {
  const desc = normalizeDesc(it.description) || normalizeDesc(it.payeeName ?? "");
  const p = it.payeeId ? top(h.byPayee[`${it.direction}|${it.payeeId}`]) : null;
  const d = desc ? top(h.byDesc[`${it.direction}|${desc}`]) : null;
  const best = p && (!d || p.n * p.share >= d.n * d.share) ? { ...p, via: "payee" } : d ? { ...d, via: "description" } : null;
  if (!best || !accounts.has(best.value)) return null;
  const confidence = Math.round(best.share * Math.min(1, 0.55 + 0.15 * best.n) * 100) / 100;
  if (confidence < 0.4) return null;
  const vendor = !it.payeeId && desc ? top(h.descPayee[`${it.direction}|${desc}`]) : null;
  const what = best.via === "payee" ? `this payee` : `"${desc.toLowerCase()}"`;
  const cp = it.payeeId ? top(h.classByPayee?.[`${it.direction}|${it.payeeId}`]) : null, cd = desc ? top(h.classByDesc?.[`${it.direction}|${desc}`]) : null;
  const cls = [cp, cd].find(c => c && c.share >= 0.7 && c.n >= 2) ?? null;
  return { kind: "categorize", accountId: best.value, classId: cls?.value ?? null, vendorId: vendor && vendor.share >= 0.8 ? vendor.value : null, confidence, source: "history",
    reason: `${best.n} of ${best.total} past ${what} lines went to ${accounts.get(best.value)!.name}` };
}
export function fromRules(it: BankItem, rules: Rule[]): Suggestion | null {
  const hay = `${it.description} ${it.payeeName ?? ""}`.toLowerCase();
  const r = rules.find(x => (!x.direction || x.direction === it.direction) && (!x.bankAccountId || x.bankAccountId === it.bankAccountId) && x.contains && hay.includes(x.contains.toLowerCase()));
  return r ? { kind: "categorize", accountId: r.accountId, classId: r.classId, confidence: 1, source: "rule", reason: `Your rule: contains "${r.contains}"` } : null;
}

// ---- transfers, card and loan payments ----
const TRANSFERISH = /\b(TRANSFER|XFER|TFR|PAYMENT|PYMT|AUTOPAY|AUTO PAY|EPAY|THANK YOU|ONLINE PMT|CRCARDPMT|CARD PMT|LOAN|MORTGAGE)\b/i;
const tokensOf = (s: string) => new Set(s.toUpperCase().replace(/[^A-Z0-9 ]+/g, " ").split(/\s+/).filter(t => t.length >= 3 && !NOISE.has(t)));
/**
 * Pairs an outflow in one bank/card account with an equal inflow in another within 5 days (a transfer seen from both sides):
 * both sides go to the transfers-in-transit account, which nets to zero. A one-sided payment that names a card, loan
 * or other balance-sheet account goes straight to that account (or to transfers in transit if that account has its own feed).
 */
export function findTransfers(items: BankItem[], accounts: Account[], clearingId: string | null, feedAccounts: Set<string>): Map<string, Suggestion> {
  const out = new Map<string, Suggestion>();
  const used = new Set<string>();
  const days = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86400000;
  const outs = items.filter(i => i.direction === "out").sort((a, b) => a.date.localeCompare(b.date));
  for (const o of outs) {
    const cands = items.filter(i => i.direction === "in" && !used.has(i.key) && i.bankAccountId !== o.bankAccountId && i.amount === o.amount && days(i.date, o.date) <= 5);
    if (!cands.length || !clearingId) continue;
    const best = cands.sort((a, b) => days(a.date, o.date) - days(b.date, o.date))[0]!;
    const named = TRANSFERISH.test(o.description) || TRANSFERISH.test(best.description);
    const confidence = named ? 0.95 : 0.8;
    const reason = `Matches ${best.direction === "in" ? "a deposit" : "a payment"} of the same amount in ${best.bankAccountName} on ${best.date}`;
    out.set(o.key, { kind: "transfer", accountId: clearingId, pairKey: best.key, confidence, source: "transfer", reason });
    out.set(best.key, { kind: "transfer", accountId: clearingId, pairKey: o.key, confidence, source: "transfer", reason: `Matches a payment of the same amount from ${o.bankAccountName} on ${o.date}` });
    used.add(o.key); used.add(best.key);
  }
  const targets = accounts.filter(a => a.active && (a.type === "Credit Card" || a.type === "Bank" || a.type === "Long Term Liability" || a.type === "Other Current Liability"));
  for (const it of items) {
    if (out.has(it.key) || !TRANSFERISH.test(it.description)) continue;
    const words = tokensOf(it.description);
    const hit = targets.filter(a => a.id !== it.bankAccountId).map(a => ({ a, score: [...tokensOf(a.name)].filter(t => words.has(t)).length })).filter(x => x.score > 0).sort((x, y) => y.score - x.score)[0];
    if (!hit) continue;
    const viaClearing = feedAccounts.has(hit.a.id) && !!clearingId;
    const loan = /LOAN|MORTGAGE/i.test(it.description) || /Liability/.test(hit.a.type) && hit.a.type !== "Credit Card";
    out.set(it.key, { kind: "transfer", accountId: viaClearing ? clearingId! : hit.a.id, confidence: 0.75, source: "transfer",
      reason: `Description mentions ${hit.a.name}${viaClearing ? "; that account has its own feed, so this waits in transfers in transit for the other side" : ""}${loan ? ". Loan payments include interest: split it once you have the statement" : ""}` });
  }
  return out;
}

/** Exact-amount match of a deposit to one open invoice, or of a payment to one open bill; a name in the description raises confidence. */
export function matchOpenDoc(it: BankItem, docs: OpenDoc[], kind: "invoice" | "bill"): Suggestion | null {
  const same = docs.filter(d => Math.abs(d.balance - it.amount) < 0.005);
  if (!same.length) return null;
  const words = tokensOf(`${it.description} ${it.payeeName ?? ""}`);
  const named = same.filter(d => [...tokensOf(d.partyName)].some(t => words.has(t)) || (it.payeeId && it.payeeId === d.partyId));
  const pick = named.length === 1 ? named[0]! : same.length === 1 ? same[0]! : null;
  if (!pick) return null;
  const confidence = named.length === 1 ? 0.95 : 0.7;
  const what = `${kind === "invoice" ? "invoice" : "bill"} ${pick.docNumber ? `#${pick.docNumber} ` : ""}from ${pick.date} for ${pick.partyName}`;
  const reason = `Same amount as open ${what}${named.length === 1 ? ", and the name matches" : ""}`;
  return kind === "invoice" ? { kind, invoiceId: pick.id, customerId: pick.partyId, docNumber: pick.docNumber, confidence, source: "match", reason }
    : { kind, billId: pick.id, vendorId: pick.partyId, docNumber: pick.docNumber, confidence, source: "match", reason };
}
export function openDocs(rows: Obj[], party: "CustomerRef" | "VendorRef"): OpenDoc[] {
  return rows.map(r => ({ id: str(r.Id), docNumber: str(r.DocNumber) || null, partyId: ref(r[party])?.value ?? "", partyName: ref(r[party])?.name ?? "", balance: r2(num(r.Balance)), date: str(r.TxnDate) }))
    .filter(d => d.id && d.partyId && d.balance > 0);
}

/** Order of preference: your rules, transfers, invoice/bill matches, then history. The rest is left for AI or you. */
export function suggestAll(items: BankItem[], ctx: { accounts: Account[]; rules: Rule[]; history: HistoryModel | null; clearingId: string | null; feedAccounts: Set<string>; invoices: OpenDoc[]; bills: OpenDoc[];
  transfers?: Map<string, Suggestion>; duplicates?: Map<string, Suggestion> }) {
  const accMap = new Map(ctx.accounts.map(a => [a.id, a]));
  const transfers = ctx.transfers ?? findTransfers(items, ctx.accounts, ctx.clearingId, ctx.feedAccounts);
  const out = new Map<string, Suggestion>();
  for (const it of items) {
    const s = ctx.duplicates?.get(it.key) ?? fromRules(it, ctx.rules) ?? transfers.get(it.key)
      ?? (it.singleLine ? (it.direction === "in" && it.txnType === "Deposit" ? matchOpenDoc(it, ctx.invoices, "invoice") : it.direction === "out" && it.txnType === "Purchase" ? matchOpenDoc(it, ctx.bills, "bill") : null) : null)
      ?? (ctx.history ? fromHistory(it, ctx.history, accMap) : null);
    if (s) out.set(it.key, s);
  }
  return out;
}

// ---- change payloads ----
const strip = (o: Obj) => { const { MetaData: _m, ...rest } = o; void _m; return rest; };
const lineDetailKey = (t: "Purchase" | "Deposit") => (t === "Purchase" ? "AccountBasedExpenseLineDetail" : "DepositLineDetail");
/** The transaction as it should be after recoding one uncategorized line. Throws if the line no longer matches what was reviewed. */
export function recodeLine(txn: Obj, it: BankItem, to: { accountId: string; classId?: string | null; vendorId?: string | null }, uncategorized: Set<string>): Obj {
  const k = lineDetailKey(it.txnType);
  const lines = (Array.isArray(txn.Line) ? txn.Line : []) as Obj[];
  const line = lines.find(l => str(l.Id) === it.lineId);
  const d = line?.[k] as Obj | undefined;
  const acc = ref(d?.AccountRef);
  if (!line || !acc || !uncategorized.has(acc.value) || r2(Math.abs(num(line.Amount))) !== it.amount) throw new StaleItemError();
  const nd: Obj = { ...d, AccountRef: { value: to.accountId } };
  if (to.classId) nd.ClassRef = { value: to.classId };
  const next: Obj = { ...strip(txn), Line: lines.map(l => (l === line ? { ...l, [k]: nd } : l)) };
  if (it.txnType === "Purchase" && to.vendorId && !ref(txn.EntityRef)) next.EntityRef = { value: to.vendorId, type: "Vendor" };
  return next;
}
/** Restores one line's account (for undo). */
export function restoreLine(txn: Obj, lineId: string, txnType: "Purchase" | "Deposit", originalLine: Obj): Obj {
  const lines = (Array.isArray(txn.Line) ? txn.Line : []) as Obj[];
  const k = lineDetailKey(txnType);
  return { ...strip(txn), Line: lines.map(l => (str(l.Id) === lineId ? { ...l, [k]: originalLine[k] } : l)) };
}
export class StaleItemError extends Error { constructor() { super("This transaction changed in QuickBooks since it was reviewed. Check QuickBooks again and review it."); } }

export function paymentForInvoice(it: BankItem, s: Extract<Suggestion, { kind: "invoice" }>): Obj {
  return { CustomerRef: { value: s.customerId }, TotalAmt: it.amount, TxnDate: it.date, PrivateNote: `Matched to bank deposit by CFO Reporting`,
    Line: [{ Amount: it.amount, LinkedTxn: [{ TxnId: s.invoiceId, TxnType: "Invoice" }] }] };
}
/** The deposit with its uncategorized line replaced by the received payment (moving it out of undeposited funds). */
export function depositLinkingPayment(txn: Obj, it: BankItem, paymentId: string, uncategorized: Set<string>): Obj {
  const lines = (Array.isArray(txn.Line) ? txn.Line : []) as Obj[];
  const line = lines.find(l => str(l.Id) === it.lineId);
  const acc = ref((line?.DepositLineDetail as Obj | undefined)?.AccountRef);
  if (!line || !acc || !uncategorized.has(acc.value) || r2(Math.abs(num(line.Amount))) !== it.amount) throw new StaleItemError();
  return { ...strip(txn), Line: lines.map(l => (l === line ? { Amount: it.amount, LinkedTxn: [{ TxnId: paymentId, TxnType: "Payment", TxnLineId: "0" }] } : l)) };
}
export function billPaymentFor(it: BankItem, s: Extract<Suggestion, { kind: "bill" }>): Obj {
  const base: Obj = { VendorRef: { value: s.vendorId }, TotalAmt: it.amount, TxnDate: it.date, PrivateNote: "Matched to bank payment by CFO Reporting",
    Line: [{ Amount: it.amount, LinkedTxn: [{ TxnId: s.billId, TxnType: "Bill" }] }] };
  return it.bankKind === "card" ? { ...base, PayType: "CreditCard", CreditCardPayment: { CCAccountRef: { value: it.bankAccountId } } }
    : { ...base, PayType: "Check", CheckPayment: { BankAccountRef: { value: it.bankAccountId }, PrintStatus: "NotSet" } };
}
/** A copy of a purchase that can be created again (for undo after it was replaced by a bill payment). */
export function recreatable(txn: Obj): Obj {
  const { Id: _i, SyncToken: _s, MetaData: _m, ...rest } = txn; void _i; void _s; void _m;
  return { ...rest, Line: ((rest.Line ?? []) as Obj[]).map(l => { const { Id: _x, ...lr } = l; void _x; return lr; }) };
}
