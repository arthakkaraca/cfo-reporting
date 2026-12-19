// FP&A engine regression. Pure; hand-checkable numbers.
import assert from "node:assert/strict";
import { addMonths, budgetVsActual, defaultDrivers, fiscalMonths, forecast, forecastRange, monthEnd, monthSpan, parsePnlByMonth, seedBudget, totalsFor } from "./engine";

// months
assert.deepEqual(fiscalMonths(2026, 1).slice(0, 2), ["2026-01", "2026-02"]);
assert.deepEqual([fiscalMonths(2026, 7)[0], fiscalMonths(2026, 7)[11]], ["2026-07", "2027-06"]);
assert.equal(addMonths("2026-11", 2), "2027-01"); assert.equal(monthEnd("2028-02"), "2028-02-29");

// P&L by month parser: parent account with a sub-account, two months, Total column ignored.
const col = (t: string, m: string) => ({ ColTitle: t, ColType: "Money", MetaData: [{ Name: "StartDate", Value: `${m}-01` }, { Name: "EndDate", Value: monthEnd(m) }] });
const d = (name: string, id: string, ...v: string[]) => ({ type: "Data", ColData: [{ value: name, id }, ...v.map(value => ({ value }))] });
const pnl = {
  Header: { ReportName: "ProfitAndLoss" },
  Columns: { Column: [{ ColTitle: "", ColType: "Account" }, col("Jan 2026", "2026-01"), col("Feb 2026", "2026-02"), { ColTitle: "Total", ColType: "Money" }] },
  Rows: { Row: [
    { type: "Section", group: "Income", Header: { ColData: [{ value: "Income" }] }, Rows: { Row: [d("Sales", "1", "1000.00", "1200.00", "2200.00")] }, Summary: { ColData: [{ value: "Total Income" }, { value: "1000.00" }, { value: "1200.00" }, { value: "2200.00" }] } },
    { type: "Section", group: "COGS", Rows: { Row: [d("Materials", "5", "400.00", "", "400.00")] }, Summary: { ColData: [{ value: "Total COGS" }, { value: "400.00" }, { value: "" }, { value: "400.00" }] } },
    { type: "Section", group: "Expenses", Header: { ColData: [{ value: "Expenses" }] }, Rows: { Row: [
      // Payroll is a parent account (own activity 100/150) with a Wages sub-account.
      { type: "Section", Header: { ColData: [{ value: "Payroll", id: "20" }, { value: "" }, { value: "" }, { value: "" }] }, Rows: { Row: [d("Wages", "21", "300.00", "300.00", "600.00")] },
        Summary: { ColData: [{ value: "Total Payroll" }, { value: "400.00" }, { value: "450.00" }, { value: "850.00" }] } },
      d("Rent", "22", "100.00", "100.00", "200.00"),
    ] }, Summary: { ColData: [{ value: "Total Expenses" }, { value: "500.00" }, { value: "550.00" }, { value: "1050.00" }] } },
  ] },
};
const parsed = parsePnlByMonth(pnl, ["2026-01", "2026-02", "2026-03"]);
const acct = (id: string) => parsed.accounts.find(a => a.id === id)!;
assert.deepEqual(acct("1").values, [1000, 1200, null]);
assert.deepEqual(acct("5").values, [400, null, null]);
assert.deepEqual(acct("20").values, [100, 150, null], "parent own activity = section total − sub-accounts");
assert.equal(acct("21").category, "Expenses");
const jan = totalsFor(parsed.accounts, 0), feb = totalsFor(parsed.accounts, 1);
assert.deepEqual(jan, { revenue: 1000, cogs: 400, grossProfit: 600, opex: 500, operatingIncome: 100, otherNet: 0, netIncome: 100 });
assert.equal(feb.netIncome, 1200 - 0 - 550);

// Budget seed: prior year × growth, by category.
const prior = { months: fiscalMonths(2025, 1), accounts: [
  { id: "1", name: "Sales", category: "Income" as const, values: Array(12).fill(1000) },
  { id: "22", name: "Rent", category: "Expenses" as const, values: Array(12).fill(100) },
  { id: "99", name: "Dormant", category: "Expenses" as const, values: Array(12).fill(0) },
] };
const budget = seedBudget(prior, { revenuePct: 10, costPct: 5 });
assert.deepEqual(budget.map(b => [b.id, b.amounts[0]]), [["1", 1100], ["22", 105]], "zero accounts dropped; growth by category");

// Budget vs actual: 2 closed months.
const actuals = { months: fiscalMonths(2026, 1), accounts: [
  { id: "1", name: "Sales", category: "Income" as const, values: [1000, 1200, ...Array(10).fill(null)] },
  { id: "22", name: "Rent", category: "Expenses" as const, values: [120, 100, ...Array(10).fill(null)] },
  { id: "50", name: "New account", category: "Expenses" as const, values: [10, 0, ...Array(10).fill(null)] },
] };
const bva = budgetVsActual(budget, actuals, 2);
const r = (k: string) => bva.find(x => x.key === k)!;
assert.deepEqual([r("1").months[0]!.variance, r("1").months[0]!.favorable], [-100, false], "revenue under budget is unfavorable");
assert.deepEqual([r("22").months[0]!.variance, r("22").months[0]!.favorable], [15, false], "rent over budget is unfavorable");
assert.equal(r("22").months[1]!.favorable, true, "rent under budget is favorable");
assert.deepEqual([r("1").ytd.actual, r("1").ytd.budget, r("1").ytd.variance], [2200, 2200, 0]);
assert.equal(r("1").months[2]!.actual, null, "future months show budget only");
assert.equal(r("50").fullYearBudget, 0, "unbudgeted account still shown");
assert.deepEqual([r("netIncome").ytd.actual, r("netIncome").ytd.budget], [2200 - 230, 2200 - 210]);
assert.equal(r("1").fullYearBudget, 13200);
const keys = bva.map(x => x.key);
assert.equal(keys.indexOf("operatingIncome"), keys.indexOf("Expenses") + 1, "net operating income right after operating expenses");
assert.deepEqual([r("operatingIncome").ytd.actual, r("operatingIncome").ytd.budget], [2200 - 230, 2200 - 210]);

// Forecast, account by account. 3 closed months; each account's run-rate is its own 3-month average.
const hm = ["2026-01", "2026-02", "2026-03"];
const A = (id: string, name: string, category: any, v: number[]) => ({ id, name, category, values: v });
const hist = [A("1", "Sales", "Income", [900, 1000, 1100]), A("2", "Materials", "COGS", [360, 400, 440]),
  A("3", "Rent", "Expenses", [500, 500, 500]), A("4", "Marketing", "Expenses", [200, 200, 200]), A("9", "Old", "Expenses", [0, 0, 0])];
const f = forecast(hm, hist, { cash: 250, ar: 1100, ap: 342 }, defaultDrivers("base"));
assert.equal(f.startMonth, "2026-04");
assert.deepEqual([f.base.revenue, f.base.grossMarginPct, f.base.dsoDays, f.base.dpoDays], [1000, 60, 30, 9]);
assert.deepEqual(f.lines.map(l => l.name), ["Sales", "Materials", "Marketing", "Rent"], "inactive accounts dropped; ordered by category then name");
assert.deepEqual([f.months[0]!.revenue, f.months[0]!.cogs, f.months[0]!.opex, f.months[0]!.netIncome], [1000, 400, 700, -100]);
assert.equal(f.months[0]!.cash, 250 - 100 - (1000 - 1100) + (round(1100 * 9 / 30) - 342));
const cashPath = f.months.map(m => m.cash);
assert.equal(f.runwayMonths, cashPath.findIndex(c => c < 0) === -1 ? null : cashPath.findIndex(c => c < 0));
// Revenue growth: COGS follows revenue; per-account override wins; hires are their own line.
const g = forecast(hm, hist, { cash: 10000, ar: 1100, ap: 342 }, { ...defaultDrivers("base"), revenueGrowthPct: 10,
  hires: [{ month: "2026-06", monthlyCost: 500, label: "Ops lead" }],
  accountOverrides: { "3": { mode: "fixed", amount: 800 }, "4": { mode: "growth", pct: 5 } } });
const line = (n: string) => g.lines.find(l => l.name === n)!;
assert.deepEqual(line("Sales").values.slice(0, 2), [1100, 1210]);
assert.deepEqual(line("Materials").values.slice(0, 2), [440, 484], "COGS follows revenue at its recent ratio");
assert.deepEqual(line("Rent").values.slice(0, 2), [800, 800]); assert.equal(line("Rent").rule, "Fixed amount");
assert.deepEqual(line("Marketing").values.slice(0, 2), [210, 220.5]);
assert.deepEqual(line("New hires").values.slice(0, 4), [0, 0, 500, 500]);
assert.equal(g.months[2]!.opex, round(800 + 200 * 1.05 ** 3 + 500));
// Target gross margin scales COGS.
const gm = forecast(hm, hist, { cash: 0, ar: 0, ap: 0 }, { ...defaultDrivers("base"), grossMarginPct: 70 });
assert.equal(gm.months[0]!.cogs, 300); assert.equal(gm.lines.find(l => l.name === "Materials")!.rule, "Scaled to 70% gross margin");
// Totals always equal the sum of the account lines.
for (const fc of [f, g, gm]) fc.months.forEach((m, k) => {
  assert.equal(round(fc.lines.reduce((s, l) => s + (l.category === "Income" ? l.values[k]! : -l.values[k]!), 0)), m.netIncome);
  assert.equal(m.operatingIncome, round(m.grossProfit - m.opex));
});
// Forecast period: default 12 months after last closed; clamped to the first open month and 36 months.
assert.deepEqual(forecastRange("2026-11"), { from: "2026-12", to: "2027-11" });
assert.deepEqual(forecastRange("2026-11", { from: "2027-01", to: "2027-12" }), { from: "2027-01", to: "2027-12" });
assert.deepEqual(forecastRange("2026-11", { from: "2026-06", to: "2026-09" }), { from: "2026-12", to: "2026-12" }, "can't forecast closed months");
assert.deepEqual(forecastRange("2026-11", { from: "2027-01", to: "2031-12" }).to, "2029-11", "at most 36 months");
assert.equal(monthSpan("2026-12", "2027-12"), 13);
// A later period carries balances forward from the projected months in between.
const drv = { ...defaultDrivers("base"), revenueGrowthPct: 3,
  cashItems: [{ month: "2026-05", amount: -2000, label: "Truck", kind: "investing" as const }, { month: "2026-08", amount: 5000, label: "Loan", kind: "financing" as const }, { month: "2026-08", amount: -300, label: "Tax" }] };
const full = forecast(hm, hist, { cash: 10000, ar: 1100, ap: 342 }, drv, { from: "2026-04", to: "2027-12" });
const later = forecast(hm, hist, { cash: 10000, ar: 1100, ap: 342 }, drv, { from: "2027-01", to: "2027-12" });
assert.equal(later.months.length, 12); assert.equal(later.startMonth, "2027-01"); assert.equal(later.firstOpenMonth, "2026-04");
assert.deepEqual(later.months[0], full.months.find(x => x.month === "2027-01"), "Jan 2027 identical whether or not earlier months are shown");
assert.equal(later.months[0]!.cashFlow.opening, full.months.find(x => x.month === "2026-12")!.cash);
assert.equal(later.lines[0]!.values.length, 12);
assert.equal(later.endingCash, full.months.find(x => x.month === "2027-12")!.cash);
// Cash flow identities hold every month.
for (const x of full.months) {
  const c = x.cashFlow;
  assert.equal(round(c.netIncome + c.changeAr + c.changeAp), c.operating);
  assert.equal(round(c.operating + c.investing + c.financing + c.other), c.netChange);
  assert.equal(round(c.opening + c.netChange), c.closing); assert.equal(c.closing, x.cash);
}
const may = full.months.find(x => x.month === "2026-05")!.cashFlow, aug = full.months.find(x => x.month === "2026-08")!.cashFlow;
assert.deepEqual([may.investing, aug.financing, aug.other], [-2000, 5000, -300], "one-off items land in their section");
assert.equal(full.months[1]!.cashFlow.opening, full.months[0]!.cashFlow.closing);
function round(n: number) { return Math.round(n * 100) / 100; }
console.log("PASS fpa engine");
