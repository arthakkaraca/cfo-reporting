import assert from "node:assert/strict";
import { billPaymentFor, defaultUncategorized, depositLinkingPayment, findTransfers, fromHistory, fromRules, itemsFrom, learnHistory, normalizeDesc, openDocs, paymentForInvoice, recodeLine,
  recreatable, StaleItemError, suggestAll, toAccount, type Account } from "./bank";
const A = (Id: string, Name: string, AccountType: string) => toAccount({ Id, Name, AccountType, Active: true });
const accounts: Account[] = [A("1", "Chase Checking", "Bank"), A("2", "Amex Business", "Credit Card"), A("90", "Uncategorized Expense", "Expense"), A("91", "Uncategorized Income", "Income"),
  A("92", "Ask My Accountant", "Expense"), A("10", "Travel", "Expense"), A("11", "Software", "Expense"), A("12", "Meals", "Expense"), A("20", "Sales", "Income"),
  A("30", "Transfers in transit", "Other Current Asset"), A("40", "SBA Loan", "Long Term Liability")];
assert.deepEqual(defaultUncategorized(accounts), ["90", "91", "92"]);
const unc = new Set(["90", "91", "92"]);
const P = (Id: string, date: string, amt: number, acc: string, bank = "1", desc = "", extra: Record<string, unknown> = {}) => ({ Id, SyncToken: "0", TxnDate: date, TotalAmt: amt, AccountRef: { value: bank },
  PaymentType: bank === "2" ? "CreditCard" : "Check", Line: [{ Id: "1", Amount: amt, DetailType: "AccountBasedExpenseLineDetail", Description: desc, AccountBasedExpenseLineDetail: { AccountRef: { value: acc } } }], ...extra });
const D = (Id: string, date: string, amt: number, acc: string, bank = "1", desc = "") => ({ Id, SyncToken: "3", TxnDate: date, TotalAmt: amt, DepositToAccountRef: { value: bank },
  Line: [{ Id: "1", Amount: amt, DetailType: "DepositLineDetail", Description: desc, DepositLineDetail: { AccountRef: { value: acc } } }] });
// ---- items
const purchases = [P("p1", "2026-12-01", 42.5, "90", "2", "UBER *TRIP HELP.UBER.COM CA"), P("p2", "2026-12-02", 1500, "90", "1", "AMEX EPAYMENT ACH PMT"),
  P("p3", "2026-12-03", 99, "10", "2", "DELTA AIR"), P("p4", "2026-12-05", 812.4, "90", "1", "ACME SUPPLY CO"), P("p5", "2026-12-06", 2100, "90", "1", "SBA LOAN PAYMENT"),
  P("p6", "2026-12-03", 1500, "91", "2", "PAYMENT RECEIVED - THANK YOU", { Credit: true })];
const deposits = [D("d1", "2026-12-04", 2500, "91", "1", "DEPOSIT NORTHWIND GROCERS ACH"), D("d2", "2026-12-04", 333.33, "91", "1", "MOBILE DEPOSIT")];
const items = [...itemsFrom("Purchase", purchases, accounts, unc), ...itemsFrom("Deposit", deposits, accounts, unc)];
assert.equal(items.length, 7);
const it = (k: string) => items.find(i => i.txnId === k)!;
assert.equal(it("p1").bankKind, "card"); assert.equal(it("p1").direction, "out"); assert.equal(it("p6").direction, "in"); assert.equal(it("d1").direction, "in");
// ---- normalization and history
assert.equal(normalizeDesc("UBER *TRIP HELP.UBER.COM CA 12/01"), "UBER TRIP HELP");
assert.equal(normalizeDesc("POS DEBIT 4821 STARBUCKS #1234 AUSTIN"), "STARBUCKS AUSTIN");
const hist = learnHistory([P("h1", "2026-06-01", 30, "10", "2", "UBER *TRIP HELP.UBER.COM CA"), P("h2", "2026-07-01", 25, "10", "2", "UBER *TRIP HELP.UBER.COM"),
  P("h3", "2026-08-01", 18, "12", "2", "UBER *TRIP HELP.UBER.COM"), P("h4", "2026-08-02", 18, "90", "2", "UBER *TRIP")], [], accounts, unc);
const accMap = new Map(accounts.map(a => [a.id, a]));
const hs = fromHistory(it("p1"), hist, accMap)!;
assert.equal(hs.kind, "categorize"); assert.equal((hs as { accountId: string }).accountId, "10"); assert.ok(hs.confidence > 0.5 && hs.confidence < 0.8, `conf ${hs.confidence}`);
assert.match(hs.reason, /2 of 3/);
// ---- rules beat everything
const rule = fromRules(it("p1"), [{ id: "r", contains: "uber", direction: "out", bankAccountId: null, accountId: "12", classId: null }])!;
assert.equal((rule as { accountId: string }).accountId, "12"); assert.equal(rule.confidence, 1);
// ---- transfers: card payment seen from both sides; loan payment to the loan account
const tr = findTransfers(items, accounts, "30", new Set(["1", "2"]));
assert.equal(tr.get(it("p2").key)?.kind, "transfer"); assert.equal((tr.get(it("p2").key) as { accountId: string }).accountId, "30");
assert.equal((tr.get(it("p6").key) as { pairKey: string }).pairKey, it("p2").key); assert.equal(tr.get(it("p2").key)!.confidence, 0.95);
const loan = tr.get(it("p5").key) as { accountId: string; reason: string };
assert.equal(loan.accountId, "40"); assert.match(loan.reason, /interest/);
assert.equal(tr.has(it("p4").key), false);
assert.equal(findTransfers(items, accounts, null, new Set()).has(it("p2").key), false); // no clearing account: no pair
// ---- invoice and bill matches
const invoices = openDocs([{ Id: "i9", DocNumber: "1043", CustomerRef: { value: "c1", name: "Northwind Grocers" }, Balance: 2500, TxnDate: "2026-11-20" },
  { Id: "i8", DocNumber: "1044", CustomerRef: { value: "c2", name: "Harbor Foods" }, Balance: 2500, TxnDate: "2026-11-21" }], "CustomerRef");
const bills = openDocs([{ Id: "b1", DocNumber: "A-77", VendorRef: { value: "v1", name: "Acme Supply" }, Balance: "812.40", TxnDate: "2026-11-30" }], "VendorRef");
const all = suggestAll(items, { accounts, rules: [], history: hist, clearingId: "30", feedAccounts: new Set(["1", "2"]), invoices, bills });
const inv = all.get(it("d1").key) as { kind: string; invoiceId: string; confidence: number };
assert.equal(inv.kind, "invoice"); assert.equal(inv.invoiceId, "i9"); assert.equal(inv.confidence, 0.95);
const bill = all.get(it("p4").key) as { kind: string; billId: string };
assert.equal(bill.kind, "bill"); assert.equal(bill.billId, "b1");
assert.equal(all.has(it("d2").key), false); // nothing to go on: left for AI or you
// ---- payloads
const recoded = recodeLine(purchases[0]!, it("p1"), { accountId: "10", vendorId: "v9" }, unc) as { Line: { AccountBasedExpenseLineDetail: { AccountRef: { value: string } } }[]; EntityRef: { value: string } };
assert.equal(recoded.Line[0]!.AccountBasedExpenseLineDetail.AccountRef.value, "10"); assert.equal(recoded.EntityRef.value, "v9");
assert.throws(() => recodeLine(P("p1", "2026-12-01", 42.5, "10", "2"), it("p1"), { accountId: "11" }, unc), StaleItemError); // already recoded elsewhere
assert.throws(() => recodeLine(P("p1", "2026-12-01", 40, "90", "2"), it("p1"), { accountId: "11" }, unc), StaleItemError); // amount changed
const pay = paymentForInvoice(it("d1"), inv as never) as { Line: { LinkedTxn: { TxnId: string }[] }[] };
assert.equal(pay.Line[0]!.LinkedTxn[0]!.TxnId, "i9");
const dep = depositLinkingPayment(deposits[0]!, it("d1"), "pay1", unc) as { Line: { LinkedTxn: { TxnId: string; TxnType: string }[] }[] };
assert.deepEqual(dep.Line[0]!.LinkedTxn[0], { TxnId: "pay1", TxnType: "Payment", TxnLineId: "0" });
const bp = billPaymentFor(it("p4"), bill as never) as { PayType: string; CheckPayment: { BankAccountRef: { value: string } } };
assert.equal(bp.PayType, "Check"); assert.equal(bp.CheckPayment.BankAccountRef.value, "1");
const rc = recreatable(purchases[3] as never) as Record<string, unknown> & { Line: Record<string, unknown>[] };
assert.equal("Id" in rc, false); assert.equal("Id" in rc.Line[0]!, false);
console.log("PASS books bank logic");
import("./ai-prompt").then(({ parseAiReply, aiAccounts, aiUserMessage }) => {
  const allowed = aiAccounts(accounts, unc);
  assert.ok(!allowed.some(a => a.id === "90"));
  const msg = aiUserMessage([it("d2")], allowed, "Food distributor");
  assert.match(msg, /MOBILE DEPOSIT/); assert.match(msg, /20\tSales\tIncome/);
  const reply = `Here you go {"results":[{"k":"${it("d2").key}","accountId":"20","confidence":0.97,"reason":"Customer deposit"},{"k":"${it("d2").key}","accountId":"10","confidence":1},{"k":"nope","accountId":"20","confidence":1},{"k":"${it("p4").key}","accountId":"90","confidence":1}]}`;
  const m = parseAiReply(reply, [it("d2"), it("p4")], allowed);
  assert.equal(m.size, 1); const s = m.get(it("d2").key)!;
  assert.equal((s as { accountId: string }).accountId, "20"); assert.equal(s.confidence, 0.9); // AI capped below rules/history certainty
  assert.equal(parseAiReply("not json", [it("d2")], allowed).size, 0);
  console.log("PASS books ai prompt");
});
