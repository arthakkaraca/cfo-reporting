// Posting and undo steps for approved bank lines. Works against any QuickBooks-like client, so it can be tested with a fake.
import { billPaymentFor, depositLinkingPayment, paymentForInvoice, recodeLine, recreatable, restoreLine, StaleItemError, type BankItem } from "./bank";
import { AccountingError } from "../accounting/errors";
import { finalSource } from "./sources";
type Obj = Record<string, unknown>;
type Entity = "purchase" | "deposit" | "payment" | "billpayment";
export type BooksClient = {
  read(entity: Entity, id: string): Promise<Obj>;
  create(entity: Entity, body: Obj, requestId: string): Promise<Obj>;
  update(entity: Entity, body: Obj, requestId: string): Promise<Obj>;
  remove(entity: Entity, ref: { Id: string; SyncToken: string }, requestId: string): Promise<void>;
};
export type Decision = { id: string; kind: "categorize" | "transfer" | "invoice" | "bill" | "duplicate"; accountId?: string; classId?: string | null; vendorId?: string | null;
  invoiceId?: string; customerId?: string; billId?: string; vendorRefId?: string; remember?: "client" | "firm"; categoryId?: string };
const ref = (v: unknown) => (v && typeof v === "object" && typeof (v as { value?: unknown }).value === "string" ? (v as { value: string; name?: string }) : null);
const entityOf = (it: BankItem) => (it.txnType === "Purchase" ? "purchase" : "deposit") as "purchase" | "deposit";
const rid = (actionId: string, step: string) => `${actionId.replace(/-/g, "").slice(0, 24)}${step}`;

function guardFinal(txn: Obj, it: BankItem) {
  const src = finalSource(txn, it.txnType);
  if (src) throw new AccountingError(409, "final_entry", `This entry came from ${src}, and entries from ${src} are final, so it wasn't changed.`);
}
export async function execute(q: BooksClient, actionId: string, d: Decision, it: BankItem, unc: Set<string>, state: Obj, save: () => Promise<void>) {
  if (d.kind === "categorize" || d.kind === "transfer") {
    const txn = await q.read(entityOf(it), it.txnId);
    guardFinal(txn, it);
    const next = recodeLine(txn, it, { accountId: d.accountId!, classId: d.classId ?? null, vendorId: d.kind === "categorize" ? d.vendorId ?? null : null }, unc);
    state.originalLine = ((txn.Line as Obj[]) ?? []).find(l => String(l.Id) === it.lineId) ?? null;
    state.setVendor = it.txnType === "Purchase" && !!d.vendorId && !ref(txn.EntityRef);
    await save();
    await q.update(entityOf(it), next, rid(actionId, "u"));
    return;
  }
  if (d.kind === "duplicate") {
    // Remove the feed's copy of an entry an integration already booked. The full copy is kept for undo.
    const txn = await q.read(entityOf(it), it.txnId);
    guardFinal(txn, it); // only the feed's copy is ever removed, never the integration's entry
    const lines = ((txn.Line as Obj[]) ?? []).filter(l => l.DetailType === "AccountBasedExpenseLineDetail" || l.DetailType === "DepositLineDetail");
    if (lines.length !== 1) throw new StaleItemError();
    recodeLine(txn, it, { accountId: "0" }, new Set([...unc, it.uncategorizedAccountId])); // throws if the line changed since review
    state.originalTxn = recreatable(txn); await save();
    await q.remove(entityOf(it), { Id: it.txnId, SyncToken: String(txn.SyncToken) }, rid(actionId, "x"));
    state.removed = true; await save();
    return;
  }
  if (d.kind === "invoice") {
    guardFinal(await q.read("deposit", it.txnId), it);
    const payment = await q.create("payment", paymentForInvoice(it, { kind: "invoice", invoiceId: d.invoiceId!, customerId: d.customerId!, docNumber: null, confidence: 1, source: "match", reason: "" }), rid(actionId, "p"));
    state.paymentId = String(payment.Id); await save();
    const dep = await q.read("deposit", it.txnId);
    state.originalLine = ((dep.Line as Obj[]) ?? []).find(l => String(l.Id) === it.lineId) ?? null; await save();
    await q.update("deposit", depositLinkingPayment(dep, it, state.paymentId as string, unc), rid(actionId, "d"));
    state.depositLinked = true; await save();
    return;
  }
  // bill: record a bill payment from this bank or card, then remove the feed's uncategorized expense it replaces.
  const txn = await q.read("purchase", it.txnId);
  guardFinal(txn, it);
  const lines = ((txn.Line as Obj[]) ?? []).filter(l => l.DetailType === "AccountBasedExpenseLineDetail" || l.DetailType === "ItemBasedExpenseLineDetail");
  if (lines.length !== 1) throw new StaleItemError();
  recodeLine(txn, it, { accountId: "0" }, unc); // throws if the line changed
  state.originalPurchase = recreatable(txn); await save();
  const bp = await q.create("billpayment", billPaymentFor(it, { kind: "bill", billId: d.billId!, vendorId: d.vendorRefId!, docNumber: null, confidence: 1, source: "match", reason: "" }), rid(actionId, "b"));
  state.billPaymentId = String(bp.Id); await save();
  await q.remove("purchase", { Id: it.txnId, SyncToken: String(txn.SyncToken) }, rid(actionId, "x"));
  state.purchaseRemoved = true; await save();
}
/** After a failure part-way through, removes whatever this action had already created so nothing is left half-done. */
export async function compensate(q: BooksClient, actionId: string, d: Decision, state: Obj) {
  if (d.kind === "invoice" && state.paymentId && !state.depositLinked) {
    const p = await q.read("payment", state.paymentId as string);
    await q.remove("payment", { Id: state.paymentId as string, SyncToken: String(p.SyncToken) }, rid(actionId, "cp"));
    state.compensated = true;
  }
  if (d.kind === "bill" && state.billPaymentId && !state.purchaseRemoved) {
    const b = await q.read("billpayment", state.billPaymentId as string);
    await q.remove("billpayment", { Id: state.billPaymentId as string, SyncToken: String(b.SyncToken) }, rid(actionId, "cb"));
    state.compensated = true;
  }
}


/** Reverses a posted action. Refuses if QuickBooks shows the transaction was changed since. */
export async function undoSteps(q: BooksClient, actionId: string, kind: Decision["kind"], it: BankItem, d: Decision, st: Obj): Promise<{ message: string; itemStatus: "open" | "resolved"; note: string }> {
  if (kind === "categorize" || kind === "transfer") {
    const txn = await q.read(entityOf(it), it.txnId);
    const line = ((txn.Line as Obj[]) ?? []).find(l => String(l.Id) === it.lineId);
    const k = it.txnType === "Purchase" ? "AccountBasedExpenseLineDetail" : "DepositLineDetail";
    if (!line || ref((line[k] as Obj | undefined)?.AccountRef)?.value !== d.accountId || !st.originalLine) throw new AccountingError(409, "changed", "This transaction was changed in QuickBooks after it was posted, so it can't be undone here.");
    const next = restoreLine(txn, it.lineId, it.txnType, st.originalLine as Obj);
    if (st.setVendor) delete (next as Obj).EntityRef;
    await q.update(entityOf(it), next, rid(actionId, "r"));
    return { message: "Undone. The line is back in uncategorized and in your queue.", itemStatus: "open", note: "Undone" };
  }
  if (kind === "duplicate") {
    await q.create(entityOf(it), st.originalTxn as Obj, rid(actionId, "rc"));
    return { message: "Undone. The feed line was recreated as uncategorized; check QuickBooks again to review it.", itemStatus: "resolved", note: "Undone: recreated as a new transaction." };
  }
  if (kind === "invoice") {
    const dep = await q.read("deposit", it.txnId);
    const lines = (dep.Line as Obj[]) ?? [];
    const linked = lines.find(l => Array.isArray(l.LinkedTxn) && (l.LinkedTxn as Obj[]).some(x => x.TxnId === st.paymentId));
    if (!linked || !st.originalLine) throw new AccountingError(409, "changed", "The deposit was changed in QuickBooks after it was posted, so it can't be undone here.");
    const { Id: _i, ...orig } = st.originalLine as Obj; void _i;
    await q.update("deposit", { ...dep, Line: lines.map(l => (l === linked ? orig : l)) }, rid(actionId, "r"));
    const p = await q.read("payment", st.paymentId as string);
    await q.remove("payment", { Id: st.paymentId as string, SyncToken: String(p.SyncToken) }, rid(actionId, "rp"));
    return { message: "Undone. The payment was removed and the deposit is back in uncategorized.", itemStatus: "open", note: "Undone" };
  }
  const bp = await q.read("billpayment", st.billPaymentId as string);
  await q.create("purchase", st.originalPurchase as Obj, rid(actionId, "rc"));
  await q.remove("billpayment", { Id: st.billPaymentId as string, SyncToken: String(bp.SyncToken) }, rid(actionId, "rb"));
  return { message: "Undone. The bill is open again and the bank line was recreated as uncategorized; check QuickBooks again to review it.", itemStatus: "resolved", note: "Undone: recreated as a new transaction. Check QuickBooks again to see it." };
}
