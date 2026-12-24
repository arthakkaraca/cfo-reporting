import assert from "node:assert/strict";
import { itemsFrom, itemsFromWhere, toAccount, type Suggestion } from "./bank";
import { bankSides, finalSource, applyClassDefaults, deferralReceipts, detectDeferrals, recognitionEntry, recognitionPlan, postedDuplicates, defaultConfig, detectIntercoAccounts, detectSource, findDuplicates, guessClass, integrationEntries, perSideTransfers, placeholderClass, profileSources, type ClientConfig } from "./sources";
const A = (Id: string, Name: string, AccountType: string, CurrentBalance?: number) => toAccount({ Id, Name, AccountType, Active: true, CurrentBalance });
const accounts = [A("211", "Chase - XPV Mgmt (7981)", "Bank"), A("212", "Chase - HartBeat Mgmt (7229)", "Bank"), A("267", "Chase CC 9009", "Credit Card"),
  A("90", "Uncategorized Expense", "Expense"), A("91", "Uncategorized Income", "Income"), A("154", "Salaries & Wages", "Expense"), A("122", "Software & Apps", "Expense"),
  A("1150040015", "XPV Group - Due to HB Mgmt", "Other Current Liability", 30000), A("1150040014", "HB Mgmt - Due from XPV Group", "Other Current Asset", 30000),
  A("1150040017", "XPV Group - Due to Aoki Mgmt", "Other Current Liability", 12500), A("1150040016", "Aoki Mgmt - Due from XPV Group", "Other Current Asset", 12500)];
const classes = [{ id: "684780", name: "1 - X&Mgmt" }, { id: "2400000000000442890", name: "5 - HartBeat Ventures" }, { id: "2400000000000442891", name: "4 - Aoki Labs" }, { id: "800009", name: "9 - Uncategorized" }];
const unc = new Set(["90", "91"]);
// ---- fingerprints (as seen in XPV Group's books)
const expensifyCard = { Id: "13541", TxnDate: "2026-12-04", TotalAmt: 229.8, AccountRef: { value: "267" }, PrivateNote: "Expense Report 2026-11-30\nImported from Expensify - https://www.expensify.com/report?reportID=R00GP12R7irz",
  Line: [{ Id: "1", Amount: 229.8, DetailType: "AccountBasedExpenseLineDetail", Description: "Slack T09dj4ur04a", AccountBasedExpenseLineDetail: { AccountRef: { value: "122" }, ClassRef: { value: "684780" } } }],
  MetaData: { CreateTime: "2026-12-07T20:41:59Z", LastUpdatedTime: "2026-12-07T20:41:59Z" } };
const expensifyReimb = { Id: "13536", TxnDate: "2026-12-08", TotalAmt: 185.48, CheckPayment: { BankAccountRef: { value: "211" } }, PrivateNote: "Expense Report 2026 November Ground Transportation\nImported from Expensify - https://www.expensify.com/report?reportID=R00DONAkhFmh" };
const ripplingJe = { Id: "13704", TxnDate: "2026-12-24", DocNumber: "121526 95e18f Payroll", Line: [
  { Amount: 400, Description: "[Rippling] Employee net pay paid by direct deposits for check date 12/24/2026", JournalEntryLineDetail: { PostingType: "Credit", AccountRef: { value: "211" } } },
  { Amount: 400, Description: "[Rippling] Contractor Payments", JournalEntryLineDetail: { PostingType: "Debit", AccountRef: { value: "154" } } }] };
const flowfi = { Id: "13695", TxnDate: "2026-11-30", DocNumber: "FlowFI-2026996", Line: [
  { Amount: 366903.58, JournalEntryLineDetail: { PostingType: "Debit", AccountRef: { value: "211" } } }, { Amount: 366903.58, JournalEntryLineDetail: { PostingType: "Credit", AccountRef: { value: "211" }, ClassRef: { value: "684780" } } }] };
const feedTmobile = { Id: "13443", TxnDate: "2026-12-02", TotalAmt: 90, AccountRef: { value: "267" }, PrivateNote: "TMOBILE POSTPAID WEB",
  Line: [{ Id: "1", Amount: 90, DetailType: "AccountBasedExpenseLineDetail", Description: "TMOBILE POSTPAID WEB", AccountBasedExpenseLineDetail: { AccountRef: { value: "122" } } }],
  MetaData: { CreateTime: "2026-12-03T10:00:00Z", LastUpdatedTime: "2026-12-03T10:00:30Z" } };
const handJe = { Id: "500", TxnDate: "2026-10-31", DocNumber: "ADJ-10", PrivateNote: "Accrue legal", Line: [] };
assert.equal(detectSource(expensifyCard, "Purchase"), "expensify");
assert.equal(detectSource(expensifyReimb, "BillPayment"), "expensify");
assert.equal(detectSource(ripplingJe, "JournalEntry"), "rippling");
assert.equal(detectSource(flowfi, "JournalEntry"), "flowfi");
assert.equal(detectSource(feedTmobile, "Purchase"), "feed");
assert.equal(detectSource(handJe, "JournalEntry"), "manual");
// ---- profile: the FlowFI re-class nets to zero on 7981 and is not counted
const prof = profileSources([{ type: "Purchase", rows: [expensifyCard, feedTmobile] }, { type: "BillPayment", rows: [expensifyReimb] }, { type: "JournalEntry", rows: [ripplingJe, flowfi] }], accounts, "2026-01-01");
const card = prof.accounts.find(a => a.accountId === "267")!, chk = prof.accounts.find(a => a.accountId === "211")!;
assert.deepEqual(card.bySource, { expensify: 1, feed: 1 }); assert.deepEqual(chk.bySource, { expensify: 1, rippling: 1 }); assert.equal(chk.total, 2);
// ---- inter-entity pairs from the chart, and class guesses
const ic = detectIntercoAccounts(accounts);
assert.equal(ic.length, 2);
const hb = ic.find(p => p.payee === "HB Mgmt")!;
assert.deepEqual([hb.dueToAccountId, hb.dueFromAccountId, hb.payer], ["1150040015", "1150040014", "XPV Group"]);
assert.equal(guessClass("Aoki Mgmt", classes), "2400000000000442891");
assert.equal(guessClass("HB Mgmt", classes), "2400000000000442890"); // initials of HartBeat
assert.ok(placeholderClass("9 - Uncategorized")); assert.ok(!placeholderClass("1 - X&Mgmt"));
// ---- the Q3 revenue share: $30,000 from 7981 to 7229, booked per side with class against the accrual
const cfg: ClientConfig = { ...defaultConfig(), classRequired: true, transferMode: "perSide",
  accountClasses: { "211": "684780", "212": "2400000000000442890", "267": "684780" },
  interco: [{ payerClassId: "684780", payeeClassId: "2400000000000442890", dueToAccountId: "1150040015", dueFromAccountId: "1150040014" }] };
const P = (Id: string, date: string, amt: number, bank: string, desc: string) => ({ Id, TxnDate: date, AccountRef: { value: bank }, Line: [{ Id: "1", Amount: amt, DetailType: "AccountBasedExpenseLineDetail", Description: desc, AccountBasedExpenseLineDetail: { AccountRef: { value: "90" } } }] });
const D = (Id: string, date: string, amt: number, bank: string, desc: string) => ({ Id, TxnDate: date, DepositToAccountRef: { value: bank }, Line: [{ Id: "1", Amount: amt, DetailType: "DepositLineDetail", Description: desc, DepositLineDetail: { AccountRef: { value: "91" } } }] });
const items = [...itemsFrom("Purchase", [P("p1", "2027-01-21", 30000, "211", "TRANSFER OF FUNDS FROM 7XXXX7981 TO 7XXXX7229"), P("p2", "2027-01-05", 400, "211", "RIPPLING PAYROLL"), P("p3", "2027-01-06", 77, "211", "SOMETHING")], accounts, unc),
  ...itemsFrom("Deposit", [D("d1", "2027-01-21", 30000, "212", "TRANSFER FROM 7981"), D("d2", "2027-01-08", 5000, "212", "TRANSFER FROM 7981")], accounts, unc)];
const it = (id: string) => items.find(i => i.txnId === id)!;
const ps = perSideTransfers(items, accounts, cfg);
const out = ps.suggestions.get(it("p1").key) as Extract<Suggestion, { kind: "transfer" }>, inn = ps.suggestions.get(it("d1").key) as Extract<Suggestion, { kind: "transfer" }>;
assert.deepEqual([out.accountId, out.classId, out.confidence], ["1150040015", "684780", 0.9]);
assert.deepEqual([inn.accountId, inn.classId], ["1150040014", "2400000000000442890"]);
// no pair for the other direction / unknown class: left for a person
const ps2 = perSideTransfers(items, accounts, { ...cfg, interco: [] });
assert.equal(ps2.suggestions.size, 0); assert.match(ps2.needsYou.get(it("p1").key)!, /expense on one side and revenue on the other/);
// more than the open accrual: lower confidence
const ps3 = perSideTransfers(items, accounts.map(a => (a.id === "1150040015" ? { ...a, balance: 10000 } : a)), cfg);
assert.equal(ps3.suggestions.get(it("p1").key)!.confidence, 0.6);
// ---- duplicates of integration entries
const entries = integrationEntries([{ type: "JournalEntry", rows: [{ ...ripplingJe, TxnDate: "2027-01-05" }] }, { type: "Purchase", rows: [expensifyCard] }], accounts);
assert.equal(entries.length, 2);
const dups = findDuplicates(items, entries);
const dp = dups.get(it("p2").key) as Extract<Suggestion, { kind: "duplicate" }>;
assert.equal(dp.kind, "duplicate"); assert.equal(dp.ofId, "13704"); assert.match(dp.reason, /400.00 on 2027-01-05 \(from Rippling\)/);
assert.equal(dups.has(it("p3").key), false);
// ---- class defaults fill only what has no class
const m = new Map<string, Suggestion>([[it("p3").key, { kind: "categorize", accountId: "122", confidence: 0.8, source: "history", reason: "" }],
  [it("d2").key, { kind: "categorize", accountId: "91", classId: "800009", confidence: 0.8, source: "history", reason: "" }]]);
applyClassDefaults(items, m, cfg);
assert.equal((m.get(it("p3").key) as { classId: string }).classId, "684780");
assert.equal((m.get(it("d2").key) as { classId: string }).classId, "800009");
// ---- already-posted duplicates on the card: the feed's categorized copy of an Expensify charge
const feedCopy = { Id: "13600", TxnDate: "2026-12-05", TotalAmt: 229.8, AccountRef: { value: "267" }, PrivateNote: "SLACK T09DJ4UR04A",
  Line: [{ Id: "1", Amount: 229.8, DetailType: "AccountBasedExpenseLineDetail", Description: "SLACK T09DJ4UR04A", AccountBasedExpenseLineDetail: { AccountRef: { value: "122" } } }],
  MetaData: { CreateTime: "2026-12-06T10:00:00Z", LastUpdatedTime: "2026-12-06T10:00:00Z" } };
const ents = integrationEntries([{ type: "Purchase", rows: [expensifyCard, feedCopy, feedTmobile] }], accounts);
assert.equal(ents.length, 1);
const pd = postedDuplicates([{ type: "Purchase", rows: [expensifyCard, feedCopy, feedTmobile] }], accounts, ents, new Set(["267"]), itemsFromWhere);
assert.equal(pd.length, 1); assert.equal(pd[0]!.item.txnId, "13600"); assert.equal(pd[0]!.item.uncategorizedAccountId, "122");
assert.match(pd[0]!.item.key, /^dup:/); assert.match((pd[0]!.suggestion as { reason: string }).reason, /229.80 on 2026-12-04 \(from Expensify\).*Already posted to Software & Apps/);
// ---- fee share paid by HartBeat to X&: expense in HartBeat's class, revenue (4012.1) in X&'s, no balance check
const pl = [...accounts, A("292", "Mgmt Fee Share - HB Mgmt/XPV (Interco)", "Expense", 0), A("1150040050", "Mgmt Fee Income - HB Mgmt (Interco)", "Income", 0)];
const shareItems = [...itemsFrom("Purchase", [P("s1", "2027-01-10", 50077.5, "212", "TRANSFER TO 7XXXX7981 MGMT FEE SHARE")], pl, unc), ...itemsFrom("Deposit", [D("s2", "2027-01-10", 50077.5, "211", "TRANSFER FROM 7XXXX7229")], pl, unc)];
const share = perSideTransfers(shareItems, pl, { ...cfg, interco: [{ payerClassId: "2400000000000442890", payeeClassId: "684780", dueToAccountId: "292", dueFromAccountId: "1150040050" }] });
const sOut = share.suggestions.get(shareItems[0]!.key) as Extract<Suggestion, { kind: "transfer" }>, sIn = share.suggestions.get(shareItems[1]!.key) as Extract<Suggestion, { kind: "transfer" }>;
assert.deepEqual([sOut.accountId, sOut.classId, sOut.confidence], ["292", "2400000000000442890", 0.9]); assert.match(sOut.reason, /^Books to/);
assert.deepEqual([sIn.accountId, sIn.classId], ["1150040050", "684780"]);
// ---- one-sided: HartBeat's line names 7981 in the memo; X&'s side was booked earlier
const one = itemsFrom("Purchase", [P("o1", "2027-01-26", 55000, "212", "TRANSFER OF FUNDS FROM 7XXXX7229 TO 7XXXX7981 01/26")], pl, unc);
const oneCfg = { ...cfg, interco: [{ payerClassId: "2400000000000442890", payeeClassId: "684780", dueToAccountId: "292", dueFromAccountId: "1150040050" }] };
const oneS = perSideTransfers(one, pl, oneCfg).suggestions.get(one[0]!.key) as Extract<Suggestion, { kind: "transfer" }>;
assert.deepEqual([oneS.accountId, oneS.classId, oneS.confidence], ["292", "2400000000000442890", 0.75]);
const oneIn = itemsFrom("Deposit", [D("o2", "2027-01-26", 1500, "211", "Online Transfer from CHK ...7229 transaction#: 31219852428")], pl, unc);
const oneInS = perSideTransfers(oneIn, pl, oneCfg).suggestions.get(oneIn[0]!.key) as Extract<Suggestion, { kind: "transfer" }>;
assert.deepEqual([oneInS.accountId, oneInS.classId], ["1150040050", "684780"]);
// ---- deferred fees: Circle $307,550 received 10/1, recognized 1/3 per month; FlowFI already did Oct and Nov
const defs = [{ id: "circle", name: "Circle management fee", contains: "XPV CIRCLE I", deferredAccountId: "300", incomeAccountId: "286", classId: "684780", months: 3 },
  { id: "ksk", name: "KSK management fee", contains: "XANDMANAGEMENT JAPAN", deferredAccountId: "1150040042", incomeAccountId: "290", classId: "684780", months: 3 }];
const fa = [...accounts, A("300", "Deferred Mgmt Fees - X&Circle", "Other Current Liability"), A("286", "Mgmt Fee Income - Circle", "Income"), A("1150040042", "Deferred Mgmt Fees - X&KSK", "Other Current Liability"), A("290", "Mgmt Fee Income - KSK Mgmt", "Income")];
const rec = itemsFrom("Deposit", [D("r1", "2027-01-02", 307550, "211", "BOOK TRANSFER CREDIT B/O: XPV CIRCLE I, LP EL SEGUNDO CA REF: Q1 2027 MANAGEMENT FEES")], fa, unc);
const rs = deferralReceipts(rec, { ...cfg, deferrals: defs }, fa).get(rec[0]!.key) as { accountId: string; classId: string };
assert.deepEqual([rs.accountId, rs.classId], ["300", "684780"]);
const dep = (Id: string, date: string, amt: number, acc: string) => ({ Id, TxnDate: date, Line: [{ Amount: amt, DepositLineDetail: { AccountRef: { value: acc } } }] });
const je = (Id: string, date: string, amt: number, doc: string) => ({ Id, TxnDate: date, DocNumber: doc, Line: [
  { Amount: amt, JournalEntryLineDetail: { PostingType: "Debit", AccountRef: { value: "300" } } }, { Amount: amt, JournalEntryLineDetail: { PostingType: "Credit", AccountRef: { value: "286" } } }] });
const plan = recognitionPlan(defs, [dep("12954", "2026-10-01", 307550, "300"), dep("13238", "2026-10-29", 20361.93, "1150040042")],
  [je("a", "2026-10-31", 102516.67, "Flowfi202610.31"), je("b", "2026-11-30", 102516.67, "FlowFI-2026985")], "2026-12-24");
const circle = plan.filter(r => r.deferralId === "circle").sort((a, b) => a.month.localeCompare(b.month));
assert.deepEqual(circle.map(r => [r.month, r.amount, r.status]), [["2026-10", 102516.67, "done"], ["2026-11", 102516.67, "done"], ["2026-12", 102516.66, "upcoming"]]);
assert.deepEqual(circle[0]!.recognizedBy, ["Flowfi202610.31"]);
const ksk = plan.filter(r => r.deferralId === "ksk").sort((a, b) => a.month.localeCompare(b.month));
assert.deepEqual(ksk.map(r => [r.month, r.amount, r.status]), [["2026-10", 6787.31, "missing"], ["2026-11", 6787.31, "missing"], ["2026-12", 6787.31, "upcoming"]]);
const entry = recognitionEntry(defs[1]!, ksk[0]!) as { TxnDate: string; Line: { Amount: number; JournalEntryLineDetail: { PostingType: string; AccountRef: { value: string }; ClassRef: { value: string } } }[] };
assert.equal(entry.TxnDate, "2026-10-31"); assert.equal(entry.Line[0]!.Amount, 6787.31);
assert.deepEqual(entry.Line.map(l => [l.JournalEntryLineDetail.PostingType, l.JournalEntryLineDetail.AccountRef.value, l.JournalEntryLineDetail.ClassRef.value]), [["Debit", "1150040042", "684780"], ["Credit", "290", "684780"]]);
const dd = detectDeferrals([...fa, A("276", "Deferred Mgmt Fees - HBV I LP", "Other Current Liability"), A("278", "Mgmt Fee Income - HB Mgmt", "Income")]);
assert.equal(dd.find(x => x.deferredAccountId === "300")?.incomeAccountId, "286");
assert.equal(dd.find(x => x.deferredAccountId === "1150040042")?.incomeAccountId, "290");
// ---- Expensify entries are final
assert.equal(finalSource({ PrivateNote: "Imported from Expensify. Report: https://www.expensify.com/report?reportID=1", Line: [] }, "Purchase"), "Expensify");
assert.equal(finalSource({ PrivateNote: "", Line: [{ Description: "AMAZON MKTPL" }] }, "Purchase"), null);
// ---- matching: any booked entry except Transfers; FlowFI class re-classes move nothing
const bankSet = new Set(["211", "212", "267"]);
const reclass = { Id: "13695", TxnDate: "2026-11-30", DocNumber: "FlowFI-2026996", Line: [
  { Amount: 366903.58, JournalEntryLineDetail: { PostingType: "Debit", AccountRef: { value: "211" } } },
  { Amount: 366903.58, JournalEntryLineDetail: { PostingType: "Credit", AccountRef: { value: "211" }, ClassRef: { value: "684780" } } }] };
assert.deepEqual(bankSides(reclass, "JournalEntry", bankSet), []);
const handBill = { Id: "bp9", TxnDate: "2027-01-05", TotalAmt: 2500, CheckPayment: { BankAccountRef: { value: "211" } }, MetaData: { CreateTime: "2027-01-05T10:00:00Z", LastUpdatedTime: "2027-01-05T10:00:00Z" } };
const xfer = { Id: "t9", TxnDate: "2027-01-05", Amount: 900, FromAccountRef: { value: "212" }, ToAccountRef: { value: "211" } };
const mEntries = integrationEntries([{ type: "BillPayment", rows: [handBill] }, { type: "Transfer", rows: [xfer] }, { type: "JournalEntry", rows: [reclass] }], accounts);
assert.deepEqual(mEntries.map(e => [e.type, e.source, e.accountId]), [["BillPayment", "manual", "211"]]);
const mItems = itemsFrom("Purchase", [P("m1", "2027-01-06", 2500, "211", "CHECK 1042"), P("m2", "2027-01-06", 900, "212", "TRANSFER OF FUNDS FROM 7XXXX7229 TO 7XXXX7981")], accounts, unc);
const mm = findDuplicates(mItems, mEntries);
const m1 = mm.get(mItems[0]!.key) as Extract<Suggestion, { kind: "duplicate" }>;
assert.deepEqual([m1.ofType, m1.ofId, m1.confidence], ["BillPayment", "bp9", 0.75]); assert.match(m1.reason, /entered by hand/);
assert.equal(mm.has(mItems[1]!.key), false);
console.log("PASS books sources, classes, per-side transfers and duplicates");
