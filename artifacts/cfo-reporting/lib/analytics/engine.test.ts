import assert from "node:assert/strict";
import { accountDrill, compareBenchmarks, expenseSpikes, health, monthlyMetrics, partyDrill, ttmTotals, type AnalyticsSnapshot } from "./engine";
const months = Array.from({ length: 24 }, (_, i) => new Date(Date.UTC(2024, 11 + i, 1)).toISOString().slice(0, 7)); // Dec 24 .. Nov 26
const flat = (v: number) => Array(24).fill(v);
const mk = (over: Partial<AnalyticsSnapshot> = {}): AnalyticsSnapshot => ({
  version: 1, refreshedAt: "", currency: "USD", basis: "Accrual", fyStartMonth: 1, lastClosedMonth: "2026-11", months,
  accounts: [
    { id: "1", name: "Sales", category: "Income", values: months.map((_, i) => (i < 12 ? 10000 : 11000)) },
    { id: "2", name: "Materials", category: "COGS", values: flat(4000) },
    { id: "3", name: "Rent", category: "Expenses", values: flat(2000) },
    { id: "4", name: "Software", category: "Expenses", values: [...Array(23).fill(500), 3000] },
  ],
  bs: months.map((month, i) => ({ month, cash: 50000 + i * 1000, ar: 11000, inventory: null, currentAssets: 80000, currentLiabilities: 40000, ap: 2000, totalAssets: 120000, totalLiabilities: 60000, equity: 60000 })),
  customers: [{ name: "Acme", last12: 60000, prior12: 50000 }, { name: "Beta", last12: 72000, prior12: 70000 }], products: null, vendors: null,
  arAging: { current: 8000, d1_30: 1000, d31_60: 500, d61_90: 1000, d90plus: 500, total: 11000 }, ...over,
});
const s = mk();
const m = monthlyMetrics(s), last = m[23]!;
assert.equal(last.revenue, 11000); assert.equal(last.grossProfit, 7000); assert.equal(last.opex, 5000); assert.equal(last.netIncome, 2000);
assert.equal(last.revenueYoYPct, 0.1); assert.equal(last.currentRatio, 2); assert.equal(last.quickRatio, (73000 + 11000) / 40000);
const days = 365; // Dec 25..Nov 26
assert.equal(last.dsoDays, Math.round(11000 / (132000 / days) * 10) / 10);
assert.equal(last.cashChange, 1000);
assert.equal(m[0]!.ttmRevenue, null); assert.equal(m[11]!.ttmRevenue, 120000);
const t = ttmTotals(s)!; assert.equal(t.revenue, 132000); assert.equal(t.netIncome, 132000 - 48000 - 24000 - (11 * 500 + 3000));
// drill-down
const exp = accountDrill(s, ["Expenses"]);
assert.deepEqual(exp.map(r => r.name), ["Rent", "Software"]);
assert.equal(exp[1]!.last12, 8500); assert.equal(exp[1]!.prior12, 6000);
assert.equal(partyDrill(s.customers)![0]!.name, "Beta");
assert.deepEqual(expenseSpikes(s).map(x => x.name), ["Software"]);
// health: profitable, growing 10%, current ratio 2, cash rising, DSO ~30 -> strong
const h = health(s);
assert.ok(h.score! >= 80, `score ${h.score}`); assert.equal(h.grade, "Strong");
assert.ok(h.alerts.some(a => a.title.startsWith("Customer concentration: Beta")), "Beta 54.5% of revenue");
assert.ok(h.alerts.some(a => a.title.includes("Software jumped")));
assert.ok(h.alerts.findIndex(a => a.severity === "info") > h.alerts.findIndex(a => a.severity === "medium"), "sorted by severity");
// a struggling company: losses, falling cash, weak liquidity
const bad = mk({ accounts: [{ id: "1", name: "Sales", category: "Income", values: months.map((_, i) => (i < 12 ? 10000 : 8000)) },
  { id: "3", name: "Payroll", category: "Expenses", values: flat(9000) }],
  bs: months.map((month, i) => ({ month, cash: 30000 - i * 1000, ar: 20000, inventory: null, currentAssets: 40000, currentLiabilities: 45000, ap: 3000, totalAssets: 60000, totalLiabilities: 50000, equity: 10000 })),
  customers: null });
const hb = health(bad);
assert.ok(hb.score! < 40, `score ${hb.score}`); assert.equal(hb.grade, "At risk");
for (const t of ["Losses three months running", "Revenue down", "Current ratio"]) assert.ok(hb.alerts.some(a => a.title.startsWith(t) && a.severity === "high"), t);
assert.ok(hb.alerts.some(a => a.title.includes("months of cash")), "runway alert");
// short history: components needing 24 months are skipped, not zeroed
const short = mk({ months: months.slice(12), accounts: s.accounts.map(a => ({ ...a, values: a.values.slice(12) })), bs: s.bs.slice(12) });
assert.equal(health(short).components.find(c => c.key === "growth")!.score, null);
assert.ok(health(short).score !== null);
// benchmarks
const rows = compareBenchmarks(s, { id: "b", name: "Peers", source: "RMA 2025", metrics: { grossMarginPct: { lower: 0.55, median: 0.6, upper: 0.65 }, dsoDays: { lower: 20, median: 25, upper: 28 } } });
assert.deepEqual(rows.map(r => [r.key, r.position]), [["grossMarginPct", "typical"], ["dsoDays", "worse"]]);
assert.deepEqual(compareBenchmarks(s, null), []);
console.log("PASS analytics engine");
