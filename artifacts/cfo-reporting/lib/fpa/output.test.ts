import assert from "node:assert/strict";
import { fiscalMonths, seedBudget } from "./engine";
import { buildModel, fpaPayload, fpaTabs, fyLabel } from "./output";
const months = fiscalMonths(2026, 1), prior = fiscalMonths(2025, 1);
const acc = (id: string, name: string, category: any, v: (number | null)[]) => ({ id, name, category, values: v });
const snap: any = {
  refreshedAt: "2026-12-19T00:00:00Z", basis: "Accrual", currency: "USD", closedMonths: 11, lastClosedMonth: "2026-11",
  prior: { months: prior, accounts: [acc("1", "Sales", "Income", Array(12).fill(1000)), acc("2", "COGS", "COGS", Array(12).fill(400)), acc("3", "Rent", "Expenses", Array(12).fill(300))] },
  current: { months, accounts: [acc("1", "Sales", "Income", [...Array(11).fill(1100), null]), acc("2", "COGS", "COGS", [...Array(11).fill(440), null]), acc("3", "Rent", "Expenses", [...Array(11).fill(300), null])] },
  balances: { cash: 5000, ar: 1100, ap: 200, asOf: "2026-11-30" },
};
const budget = seedBudget(snap.prior, { revenuePct: 10, costPct: 0 });
const m = buildModel(2026, 1, budget, {}, snap);
assert.equal(m.fyLabel, "FY2026"); assert.equal(fyLabel(2026, 7), "FY2026–27 (Jul 26 – Jun 27)");
const ni = m.bva.find(r => r.key === "netIncome")!;
assert.deepEqual([ni.ytd.actual, ni.ytd.budget, ni.ytd.variance], [11 * 360, 11 * 400, -440]);
assert.equal(m.forecasts.base!.startMonth, "2026-12");
assert.equal(m.forecasts.base!.months[0]!.revenue, 1100);
assert.ok(m.forecasts.upside!.totals.revenue > m.forecasts.base!.totals.revenue && m.forecasts.base!.totals.revenue > m.forecasts.downside!.totals.revenue);
const tabs = fpaTabs("Brava", m);
assert.deepEqual(tabs.map(t => t.title), ["Budget vs Actual YTD", "Variance by Month", "Budget", "Scenarios", "Forecast Base", "Forecast Upside", "Forecast Downside"]);
for (const tab of tabs) for (const r of tab.rows) for (const c of r.cells) assert.ok(c.v === null || typeof c.v === "string" || Number.isFinite(c.v), `${tab.title}: bad cell ${String(c.v)}`);
assert.ok(tabs.find(t => t.title === "Forecast Base")!.rows.some(r => r.cells[0]?.v === "Cash from operations"), "Sheet has the projected cash flow");
assert.ok(tabs.find(t => t.title === "Forecast Base")!.rows.some(r => r.cells[0]?.v === "Net operating income"));
assert.ok(tabs.find(t => t.title === "Budget vs Actual YTD")!.rows.some(r => r.cells[0]?.v === "Net operating income"));
const ranged = buildModel(2026, 1, budget, {}, snap, { from: "2027-01", to: "2027-12" });
assert.equal(ranged.forecasts.base!.startMonth, "2027-01"); assert.equal(ranged.forecasts.base!.months.length, 12);
assert.ok(fpaTabs("Brava", ranged).find(t => t.title === "Scenarios")!.rows[1]!.cells[0]!.v!.toString().includes("Jan 27 – Dec 27"));
const p = fpaPayload(m);
assert.equal(typeof p.scenarios[0]!.months[0]!.operating, "number");
assert.equal(p.scenarios.length, 3); assert.equal(p.bva.find(r => r.key === "netIncome")!.ytd.variance, -440);
assert.ok(!JSON.stringify(p).includes("hires") && !JSON.stringify(p).includes("rule") && !JSON.stringify(p).includes("runRate"), "client payload has no rules or assumptions");
assert.deepEqual(p.scenarios[0]!.lines!.map(l => l.name), ["Sales", "COGS", "Rent"]);
assert.equal(p.bva.find(r => r.key === "3")!.category, "Expenses");
assert.equal(p.scenarios[0]!.months[0]!.operatingIncome, p.scenarios[0]!.months[0]!.grossProfit - p.scenarios[0]!.months[0]!.opex);
// No closed months yet and no balances: no forecast, clear note.
const empty = buildModel(2027, 1, budget, {}, { ...snap, closedMonths: 0, lastClosedMonth: null, balances: null, current: { months: fiscalMonths(2027, 1), accounts: [] } });
assert.equal(Object.keys(empty.forecasts).length, 0); assert.ok(empty.forecastNote);
assert.equal(fpaTabs("Brava", empty).length, 3);
console.log("PASS fpa output");
