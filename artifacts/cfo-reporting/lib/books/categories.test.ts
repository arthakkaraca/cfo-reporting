import assert from "node:assert/strict";
import { learnHistory, toAccount, type Account, itemsFrom } from "./bank";
import { accuracyTest, DEFAULT_CATEGORIES, DEFAULT_FIRM_RULES, fromFirmRules, nameScore, suggestMapping, suggestWithFirm, type Category, type FirmRule, type MapEntry } from "./categories";
const cats: Category[] = DEFAULT_CATEGORIES.map(([key, name, kind, direction, line, synonyms], i) => ({ id: `c-${key}`, key, name, kind, direction, line, synonyms, position: i, active: true }));
const firm: FirmRule[] = DEFAULT_FIRM_RULES.map(([contains, direction, key], i) => ({ id: `r${i}`, contains, direction, categoryId: `c-${key}` }));
assert.equal(new Set(DEFAULT_CATEGORIES.map(c => c[0])).size, DEFAULT_CATEGORIES.length);
assert.ok(DEFAULT_FIRM_RULES.every(r => DEFAULT_CATEGORIES.some(c => c[0] === r[2])), "every starter rule points at a category");
const A = (Id: string, Name: string, AccountType: string) => toAccount({ Id, Name, AccountType, Active: true });
// Client A: separate Meals and Travel; client B: one combined account
const clientA: Account[] = [A("1", "Checking", "Bank"), A("2", "Amex", "Credit Card"), A("90", "Uncategorized Expense", "Expense"), A("91", "Uncategorized Income", "Income"),
  A("10", "Travel", "Expense"), A("12", "Meals and Entertainment", "Expense"), A("11", "Dues & Subscriptions", "Expense"), A("13", "Advertising & Marketing", "Expense"),
  A("20", "Sales", "Income"), A("21", "Cost of Goods Sold", "Cost of Goods Sold"), A("30", "Owner's Draw", "Equity"), A("31", "Payroll Expenses", "Expense")];
const clientB: Account[] = [A("1", "Operating", "Bank"), A("90", "Uncategorized Expense", "Expense"), A("50", "T&E", "Expense"), A("51", "Computer and Internet Expenses", "Expense")];
const unc = new Set(["90", "91"]);
const c = (k: string) => cats.find(x => x.key === k)!;
assert.equal(nameScore(c("travel"), clientA.find(a => a.id === "10")!), 1);
assert.ok(nameScore(c("meals"), clientA.find(a => a.id === "12")!) >= 0.8);
const mA = suggestMapping(cats, clientA, null, firm, unc);
const acct = (m: Map<string, MapEntry>, k: string) => m.get(`c-${k}`)?.accountId ?? null;
assert.equal(acct(mA, "travel"), "10"); assert.equal(acct(mA, "meals"), "12"); assert.equal(acct(mA, "software"), "11"); assert.equal(acct(mA, "advertising"), "13");
assert.equal(acct(mA, "product_sales"), "20"); assert.equal(acct(mA, "materials"), "21"); assert.equal(acct(mA, "owner_draws"), "30"); assert.equal(acct(mA, "wages"), "31");
assert.equal(acct(mA, "travel") === acct(mA, "meals"), false);
assert.equal(acct(mA, "refunds_given"), null); // "Sales" must not be taken for "sales returns"
assert.equal(nameScore(c("travel"), A("x", "Travel Expenses", "Expense")), 1);
assert.ok(nameScore(c("vehicle"), A("x", "Auto & Truck Fuel", "Expense")) >= 0.8);
// Client B has odd names: history evidence maps both travel and meals vendors to T&E
const P = (Id: string, date: string, amt: number, acc: string, desc: string, bank = "1") => ({ Id, TxnDate: date, AccountRef: { value: bank }, Line: [{ Id: "1", Amount: amt, DetailType: "AccountBasedExpenseLineDetail", Description: desc, AccountBasedExpenseLineDetail: { AccountRef: { value: acc } } }] });
const histB = learnHistory([P("h1", "2026-03-01", 30, "50", "UBER *TRIP"), P("h2", "2026-04-01", 25, "50", "UBER *TRIP"), P("h3", "2026-04-02", 12, "50", "DOORDASH ORDER"), P("h4", "2026-05-02", 9, "50", "DOORDASH ORDER"),
  P("h5", "2026-05-03", 54.99, "51", "ADOBE CREATIVE"), P("h6", "2026-06-03", 54.99, "51", "ADOBE CREATIVE")], [], clientB, unc);
const mB = suggestMapping(cats, clientB, histB, firm, unc);
assert.equal(acct(mB, "travel"), "50"); assert.equal(acct(mB, "meals"), "50"); assert.equal(acct(mB, "software"), "51");
assert.equal(mB.get("c-travel")!.source, "history"); assert.equal(acct(mB, "rent"), null);
// Firm rules through the mapping; the longer rule wins ("uber eats" → meals, not "uber" → travel)
const items = itemsFrom("Purchase", [P("p1", "2026-12-01", 40, "90", "UBER   EATS PENDING", "2"), P("p2", "2026-12-02", 20, "90", "UBER *TRIP", "2"), P("p3", "2026-12-03", 99, "90", "RANDOM LLC", "2")], clientA, unc);
const catMap = new Map(cats.map(x => [x.id, x]));
const confirmed = new Map([...mA].map(([k, v]) => [k, { ...v, confirmed: true }]));
const eats = fromFirmRules(items[0]!, firm, catMap, confirmed)!;
assert.equal((eats as { accountId: string }).accountId, "12"); assert.equal(eats.confidence, 0.85); assert.equal(eats.source, "firm");
assert.equal(fromFirmRules(items[0]!, firm, catMap, mA)!.confidence, 0.7);
// History beats a firm rule only when it is very consistent
const histA = learnHistory([1, 2, 3, 4, 5].map(i => P(`x${i}`, `2026-0${i}-01`, 20, "12", "UBER *TRIP", "2")), [], clientA, unc); // this client books Uber rides as meals
const s = suggestWithFirm(items, { accounts: clientA, rules: [], history: histA, clearingId: null, feedAccounts: new Set(), invoices: [], bills: [], firmRules: firm, categories: cats, mapping: confirmed });
assert.equal((s.get(items[1]!.key) as { accountId: string; source: string }).source, "history");
assert.equal(s.has(items[2]!.key), false);
// Accuracy test: lines before the test window teach; the test window is scored against how lines were actually booked
const past = [P("t1", "2026-07-01", 30, "10", "UBER *TRIP", "2"), P("t2", "2026-08-01", 30, "10", "UBER *TRIP", "2"), P("t3", "2026-08-05", 15, "12", "STARBUCKS 123", "2")];
const recent = [P("t4", "2026-11-01", 31, "10", "UBER *TRIP", "2"), P("t5", "2026-11-02", 16, "12", "STARBUCKS 555", "2"), P("t6", "2026-11-03", 64.99, "11", "ADOBE CC", "2"),
  P("t7", "2026-11-04", 500, "13", "UNKNOWN VENDOR", "2"), P("t8", "2026-11-05", 75, "12", "DOORDASH", "2"), P("t9", "2026-11-06", 900, "90", "STILL UNCATEGORIZED", "2")];
const acc = accuracyTest([...past, ...recent], [], clientA, unc, "2026-10-01", "2026-12-31", { rules: [], firmRules: firm, categories: cats, mapping: confirmed, learn: (p, d) => learnHistory(p, d, clientA, unc) });
assert.equal(acc.lines, 5); // uncategorized line not scored
assert.equal(acc.suggested, 4); assert.equal(acc.correct, 4);
assert.ok(acc.byAccount.some(b => b.accountId === "13" && b.correct === 0));
// A wrong mapping shows up as misses
const wrong = new Map(confirmed); wrong.set("c-meals", { ...confirmed.get("c-meals")!, accountId: "10" });
const acc2 = accuracyTest([...past, ...recent], [], clientA, unc, "2026-10-01", "2026-12-31", { rules: [], firmRules: firm, categories: cats, mapping: wrong, learn: (p, d) => learnHistory(p, d, clientA, unc) });
assert.ok(acc2.correct < acc.correct); assert.ok(acc2.misses.some(m => m.actual === "Meals and Entertainment" && m.suggested === "Travel"));
console.log("PASS books categories, mapping and accuracy");
import("./ai-prompt").then(({ parseAiMap, aiMapMessage }) => {
  const m = parseAiMap(`{"results":[{"c":"c-rent","accountId":"50","reason":"closest"},{"c":"c-rent","accountId":"51"},{"c":"zzz","accountId":"50"},{"c":"c-meals","accountId":"999"}]}`, new Set(["c-rent", "c-meals"]), clientB);
  assert.equal(m.size, 1); assert.equal(m.get("c-rent")!.accountId, "50");
  assert.match(aiMapMessage([{ id: "c-rent", name: "Rent & lease", line: "Occupancy" }], clientB), /c-rent\tRent & lease\tOccupancy/);
  console.log("PASS books ai mapping prompt");
});
