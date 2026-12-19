// FP&A engine regression. Pure; hand-checkable numbers.
import assert from "node:assert/strict";
import { addMonths, budgetVsActual, defaultDrivers, fiscalMonths, forecast, monthEnd, parsePnlByMonth, seedBudget, totalsFor } from "./engine";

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
assert.deepEqual(jan, { revenue: 1000, cogs: 400, grossProfit: 600, opex: 500, otherNet: 0, netIncome: 100 });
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

// Forecast: flat base from last 3 months, AR/AP at current days, runway when cash runs out.
const hist = [1, 2, 3].map(i => ({ month: `2026-0${i}`, totals: { revenue: 1000, cogs: 400, grossProfit: 600, opex: 700, otherNet: 0, netIncome: -100 } }));
const f = forecast(hist, { cash: 250, ar: 1000, ap: 330 }, defaultDrivers("base"));
assert.equal(f.startMonth, "2026-04");
assert.deepEqual([f.base.revenue, f.base.grossMarginPct, f.base.dsoDays, f.base.dpoDays], [1000, 60, 30, 9]);
assert.deepEqual([f.months[0]!.revenue, f.months[0]!.netIncome, f.months[0]!.cash], [1000, -100, 150]);
assert.equal(f.runwayMonths, 2, "cash 250 → 150 → 50 → −50: two full months of runway");
const up = forecast(hist, { cash: 250, ar: 1000, ap: 330 }, { ...defaultDrivers("base"), revenueGrowthPct: 10, cashItems: [{ month: "2026-04", amount: 5000, label: "Loan" }] });
assert.equal(up.months[0]!.revenue, 1100);
assert.equal(up.months[0]!.cash, 250 + (1100 - 440 - 700) - (1100 - 1000) + (round(1140 * 9 / 30) - 330) + 5000);
assert.equal(up.runwayMonths, null);
const hire = forecast(hist, { cash: 10000, ar: 1000, ap: 330 }, { ...defaultDrivers("base"), hires: [{ month: "2026-06", monthlyCost: 500, label: "Ops lead" }] });
assert.deepEqual(hire.months.slice(0, 4).map(m => m.opex), [700, 700, 1200, 1200], "hire cost starts in its month");
function round(n: number) { return Math.round(n * 100) / 100; }
console.log("PASS fpa engine");
