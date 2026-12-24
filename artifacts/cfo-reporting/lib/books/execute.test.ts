// Posting and undo against an in-memory QuickBooks that enforces sync tokens and request-id idempotency.
import assert from "node:assert/strict";
import { itemsFrom, toAccount } from "./bank";
import { compensate, execute, undoSteps, type BooksClient, type Decision } from "./execute";
type Obj = Record<string, unknown>;
function fakeQbo(seed: Record<string, Obj[]>) {
  const db: Record<string, Map<string, Obj>> = {}; let next = 100; const seen = new Map<string, Obj>(); const calls: string[] = []; let failOn: string | null = null;
  for (const [e, rows] of Object.entries(seed)) db[e] = new Map(rows.map(r => [String(r.Id), structuredClone(r)]));
  const tbl = (e: string) => (db[e] ??= new Map());
  const once = (rid: string, f: () => Obj) => { if (seen.has(rid)) return structuredClone(seen.get(rid)!); const r = f(); seen.set(rid, structuredClone(r)); return r; };
  const maybeFail = (what: string) => { calls.push(what); if (failOn && what.startsWith(failOn)) throw new Error(`QuickBooks rejected ${what}`); };
  const q: BooksClient = {
    async read(e, id) { maybeFail(`read ${e}`); const r = tbl(e).get(id); if (!r) throw new Error(`${e} ${id} not found`); return structuredClone(r); },
    async create(e, body, rid) { maybeFail(`create ${e}`); return once(rid, () => { const r = { ...structuredClone(body), Id: String(next++), SyncToken: "0" }; tbl(e).set(r.Id as string, r); return structuredClone(r); }); },
    async update(e, body, rid) { maybeFail(`update ${e}`); return once(rid, () => { const cur = tbl(e).get(String(body.Id)); if (!cur) throw new Error("not found");
      if (cur.SyncToken !== body.SyncToken) throw new Error("stale object"); const r = { ...structuredClone(body), SyncToken: String(Number(cur.SyncToken) + 1) }; tbl(e).set(String(body.Id), r); return structuredClone(r); }); },
    async remove(e, ref, rid) { maybeFail(`remove ${e}`); once(rid, () => { const cur = tbl(e).get(ref.Id); if (!cur || cur.SyncToken !== ref.SyncToken) throw new Error("stale or missing"); tbl(e).delete(ref.Id); return {}; }); },
  };
  return { q, db, calls, fail: (w: string | null) => { failOn = w; } };
}
const A = (Id: string, Name: string, AccountType: string) => toAccount({ Id, Name, AccountType, Active: true });
const accounts = [A("1", "Checking", "Bank"), A("2", "Card", "Credit Card"), A("90", "Uncategorized Expense", "Expense"), A("91", "Uncategorized Income", "Income"), A("10", "Travel", "Expense")];
const unc = new Set(["90", "91"]);
const purchase = { Id: "p1", SyncToken: "0", TxnDate: "2026-12-01", TotalAmt: 42.5, AccountRef: { value: "2" }, PaymentType: "CreditCard",
  Line: [{ Id: "1", Amount: 42.5, DetailType: "AccountBasedExpenseLineDetail", Description: "UBER", AccountBasedExpenseLineDetail: { AccountRef: { value: "90" } } }] };
const billPurchase = { ...structuredClone(purchase), Id: "p2", AccountRef: { value: "1" }, PaymentType: "Check", TotalAmt: 812.4,
  Line: [{ Id: "1", Amount: 812.4, DetailType: "AccountBasedExpenseLineDetail", Description: "ACME", AccountBasedExpenseLineDetail: { AccountRef: { value: "90" } } }] };
const deposit = { Id: "d1", SyncToken: "2", TxnDate: "2026-12-04", TotalAmt: 2500, DepositToAccountRef: { value: "1" },
  Line: [{ Id: "1", Amount: 2500, DetailType: "DepositLineDetail", Description: "NORTHWIND", DepositLineDetail: { AccountRef: { value: "91" } } }] };
const items = [...itemsFrom("Purchase", [purchase, billPurchase], accounts, unc), ...itemsFrom("Deposit", [deposit], accounts, unc)];
const item = (id: string) => items.find(i => i.txnId === id)!;
const line = (o: Obj, k: string) => ((o.Line as Obj[])[0]![k] as { AccountRef: { value: string } }).AccountRef.value;
(async () => {
  // categorize, then undo
  {
    const f = fakeQbo({ purchase: [purchase] }); const st: Obj = {};
    const d: Decision = { id: "x", kind: "categorize", accountId: "10", vendorId: "v7" };
    await execute(f.q, "a1a1a1a1-0000-0000-0000-000000000001", d, item("p1"), unc, st, async () => {});
    const after = f.db.purchase!.get("p1")!;
    assert.equal(line(after, "AccountBasedExpenseLineDetail"), "10"); assert.deepEqual(after.EntityRef, { value: "v7", type: "Vendor" }); assert.equal(after.SyncToken, "1");
    // posting the same approved line twice is refused: it is no longer uncategorized
    await assert.rejects(execute(f.q, "a1a1a1a1-0000-0000-0000-000000000002", d, item("p1"), unc, {}, async () => {}), /changed in QuickBooks/);
    const u = await undoSteps(f.q, "a1a1a1a1-0000-0000-0000-000000000001", "categorize", item("p1"), d, st);
    const back = f.db.purchase!.get("p1")!;
    assert.equal(line(back, "AccountBasedExpenseLineDetail"), "90"); assert.equal(back.EntityRef, undefined); assert.equal(u.itemStatus, "open");
    // undo refuses when someone recoded it again in QuickBooks
    await execute(f.q, "a1a1a1a1-0000-0000-0000-000000000003", d, item("p1"), unc, st, async () => {});
    const cur = f.db.purchase!.get("p1")!; ((cur.Line as Obj[])[0]!.AccountBasedExpenseLineDetail as Obj).AccountRef = { value: "77" };
    await assert.rejects(undoSteps(f.q, "a1a1a1a1-0000-0000-0000-000000000003", "categorize", item("p1"), d, st), /changed in QuickBooks/);
  }
  // invoice match: payment created and linked into the deposit; undo removes the payment and restores the line
  {
    const f = fakeQbo({ deposit: [deposit] }); const st: Obj = {};
    const d: Decision = { id: "x", kind: "invoice", invoiceId: "i9", customerId: "c1" };
    await execute(f.q, "b2b2b2b2-0000-0000-0000-000000000001", d, item("d1"), unc, st, async () => {});
    const pay = f.db.payment!.get(st.paymentId as string)!;
    assert.equal(pay.TotalAmt, 2500); assert.deepEqual((pay.Line as Obj[])[0]!.LinkedTxn, [{ TxnId: "i9", TxnType: "Invoice" }]);
    assert.deepEqual((f.db.deposit!.get("d1")!.Line as Obj[])[0]!.LinkedTxn, [{ TxnId: st.paymentId, TxnType: "Payment", TxnLineId: "0" }]);
    await undoSteps(f.q, "b2b2b2b2-0000-0000-0000-000000000001", "invoice", item("d1"), d, st);
    assert.equal(f.db.payment!.size, 0); assert.equal(line(f.db.deposit!.get("d1")!, "DepositLineDetail"), "91");
  }
  // invoice match fails at the deposit update: the payment it created is removed again
  {
    const f = fakeQbo({ deposit: [deposit] }); const st: Obj = {};
    const d: Decision = { id: "x", kind: "invoice", invoiceId: "i9", customerId: "c1" };
    f.fail("update deposit");
    await assert.rejects(execute(f.q, "c3c3c3c3-0000-0000-0000-000000000001", d, item("d1"), unc, st, async () => {}));
    f.fail(null);
    await compensate(f.q, "c3c3c3c3-0000-0000-0000-000000000001", d, st);
    assert.equal(f.db.payment!.size, 0); assert.equal(st.compensated, true); assert.equal(line(f.db.deposit!.get("d1")!, "DepositLineDetail"), "91");
  }
  // bill match: bill payment from the bank replaces the feed's expense; undo recreates the expense and removes the payment
  {
    const f = fakeQbo({ purchase: [billPurchase] }); const st: Obj = {};
    const d: Decision = { id: "x", kind: "bill", billId: "b1", vendorRefId: "v1" };
    await execute(f.q, "d4d4d4d4-0000-0000-0000-000000000001", d, item("p2"), unc, st, async () => {});
    assert.equal(f.db.purchase!.has("p2"), false);
    const bp = f.db.billpayment!.get(st.billPaymentId as string)!;
    assert.equal(bp.PayType, "Check"); assert.deepEqual((bp.CheckPayment as Obj).BankAccountRef, { value: "1" });
    const u = await undoSteps(f.q, "d4d4d4d4-0000-0000-0000-000000000001", "bill", item("p2"), d, st);
    assert.equal(f.db.billpayment!.size, 0); assert.equal(f.db.purchase!.size, 1); assert.equal(u.itemStatus, "resolved");
    const re = [...f.db.purchase!.values()][0]!;
    assert.equal(re.TotalAmt, 812.4); assert.equal(line(re, "AccountBasedExpenseLineDetail"), "90");
  }
  // bill match fails when removing the expense: the bill payment is removed again, the expense stays
  {
    const f = fakeQbo({ purchase: [billPurchase] }); const st: Obj = {};
    const d: Decision = { id: "x", kind: "bill", billId: "b1", vendorRefId: "v1" };
    f.fail("remove purchase");
    await assert.rejects(execute(f.q, "e5e5e5e5-0000-0000-0000-000000000001", d, item("p2"), unc, st, async () => {}));
    f.fail(null); await compensate(f.q, "e5e5e5e5-0000-0000-0000-000000000001", d, st);
    assert.equal(f.db.billpayment!.size, 0); assert.equal(f.db.purchase!.has("p2"), true);
  }
  // duplicate: the feed copy is removed; undo recreates it
  {
    const f = fakeQbo({ purchase: [purchase] }); const st: Obj = {};
    const d: Decision = { id: "x", kind: "duplicate" };
    await execute(f.q, "f6f6f6f6-0000-0000-0000-000000000001", d, item("p1"), unc, st, async () => {});
    assert.equal(f.db.purchase!.size, 0);
    const u = await undoSteps(f.q, "f6f6f6f6-0000-0000-0000-000000000001", "duplicate", item("p1"), d, st);
    assert.equal(f.db.purchase!.size, 1); assert.equal(u.itemStatus, "resolved");
    assert.equal(line([...f.db.purchase!.values()][0]!, "AccountBasedExpenseLineDetail"), "90");
  }
  // an Expensify entry is final: neither recoded nor removed
  {
    const exp = { ...purchase, PrivateNote: "Imported from Expensify. Report: https://www.expensify.com/report?reportID=42" };
    const f = fakeQbo({ purchase: [exp] });
    await assert.rejects(execute(f.q, "a7a7a7a7-0000-0000-0000-000000000001", { id: "x", kind: "duplicate" }, item("p1"), unc, {}, async () => {}), /final/);
    await assert.rejects(execute(f.q, "a7a7a7a7-0000-0000-0000-000000000002", { id: "x", kind: "categorize", accountId: "60" }, item("p1"), unc, {}, async () => {}), /final/);
    assert.equal(f.db.purchase!.size, 1); assert.equal(line([...f.db.purchase!.values()][0]!, "AccountBasedExpenseLineDetail"), "90");
  }
  // a repeated request id does not post twice
  {
    const f = fakeQbo({ deposit: [deposit] });
    const p1 = await f.q.create("payment", { TotalAmt: 1 }, "same"), p2 = await f.q.create("payment", { TotalAmt: 1 }, "same");
    assert.equal(p1.Id, p2.Id); assert.equal(f.db.payment!.size, 1);
  }
  console.log("PASS books posting and undo");
})().catch(e => { console.error(e); process.exit(1); });
