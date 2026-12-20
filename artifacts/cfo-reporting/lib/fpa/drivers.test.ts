import assert from "node:assert/strict";
import { detailAmounts, historyWeights, priorYearFrom, resolveBudget, spreadAmounts, suggestRatio, type DetailLine } from "./drivers";
import { forecast, defaultDrivers, seasonalIndex, type BudgetLine, type AccountSeries } from "./engine";
const z = () => Array(12).fill(0) as number[];
const flat = (v: number) => Array(12).fill(v) as number[];
// ---- detail lines
const pay: DetailLine = { id: "p", kind: "payroll", label: "Controller", headcount: 2, annualSalary: 120000, startMonth: 2, endMonth: 11, raisePct: 10, raiseMonth: 6, burdenPct: 20 };
const pa = detailAmounts(pay);
assert.equal(pa[0], 0); assert.equal(pa[2], 24000); assert.equal(pa[6], 26400);
assert.deepEqual(detailAmounts({ id: "u", kind: "units", label: "Widgets", units: [10, ...Array(11).fill(0)], rate: 3.5 }).slice(0, 2), [35, 0]);
// ---- dependencies
const lines: BudgetLine[] = [
  { id: "sales", name: "Sales", category: "Income", amounts: z(), details: [{ id: "u", kind: "units", label: "Units", units: flat(100), rate: 10 }] },
  { id: "svc", name: "Services", category: "Income", amounts: flat(500) },
  { id: "mat", name: "Materials", category: "COGS", amounts: z(), driver: { base: { kind: "account", id: "sales" }, pct: 40, lagMonths: 0 } },
  { id: "comm", name: "Commissions", category: "Expenses", amounts: z(), driver: { base: { kind: "total", total: "revenue" }, pct: 10, lagMonths: 1 } },
  { id: "fees", name: "Card fees", category: "Expenses", amounts: z(), driver: { base: { kind: "account", id: "comm" }, pct: 50, lagMonths: 0 } },
  { id: "bad", name: "Bad", category: "Expenses", amounts: flat(7), driver: { base: { kind: "total", total: "opex" }, pct: 5, lagMonths: 0 } },
  { id: "rent", name: "Rent", category: "Expenses", amounts: z(), spread: { annual: 1200, method: "equal" } },
];
const prior = priorYearFrom({ months: [], accounts: [{ id: "sales", name: "Sales", category: "Income", values: flat(800) }, { id: "svc", name: "Services", category: "Income", values: flat(400) }] });
const r = resolveBudget(lines, prior);
const get = (id: string) => r.lines.find(l => l.id === id)!.amounts;
assert.deepEqual(get("sales"), flat(1000));
assert.deepEqual(get("mat"), flat(400));
assert.equal(get("comm")[0], 120); // lag 1: prior-year December total revenue 1,200 x 10%
assert.equal(get("comm")[1], 150); // January revenue 1,500 x 10%
assert.equal(get("fees")[1], 75);
assert.deepEqual(get("bad"), flat(7)); // can't depend on a total that includes itself
assert.ok(r.problems.some(p => p.id === "bad"));
assert.deepEqual(get("rent"), flat(100));
// cycle
const cyc = resolveBudget([{ id: "a", name: "A", category: "Expenses", amounts: flat(1), driver: { base: { kind: "account", id: "b" }, pct: 10, lagMonths: 0 } },
  { id: "b", name: "B", category: "Expenses", amounts: flat(2), driver: { base: { kind: "account", id: "a" }, pct: 10, lagMonths: 0 } }]);
assert.ok(cyc.problems.length >= 1);
// ---- spreads and seasonality
const sp = spreadAmounts({ annual: 1000, method: "manual", weights: [30, 10, 10, 10, 10, 10, 10, 10, 0, 0, 0, 0] }, null);
assert.equal(sp.amounts[0], 300); assert.equal(sp.amounts.reduce((a, b) => a + b, 0), 1000);
const odd = spreadAmounts({ annual: 100, method: "equal" }, null); assert.equal(Math.round(odd.amounts.reduce((a, b) => a + b, 0) * 100), 10000);
const histMonths = Array.from({ length: 12 }, (_, i) => `2025-${String(i + 1).padStart(2, "0")}`);
const hist = { months: histMonths, accounts: [{ id: "s", category: "Income" as const, values: [200, ...Array(11).fill(100)] }, { id: "c", category: "COGS" as const, values: [80, ...Array(11).fill(40)] }] };
const fiscalJul = Array.from({ length: 12 }, (_, i) => { const mm = ((6 + i) % 12) + 1; return `${mm >= 7 ? 2026 : 2027}-${String(mm).padStart(2, "0")}`; });
const hw = historyWeights(hist, "s", fiscalJul)!;
assert.equal(Math.round(hw[6]! * 1300), 200); // January is the 7th month of a July fiscal year
assert.equal(spreadAmounts({ annual: 1300, method: "history" }, hw).amounts[6], 200);
assert.deepEqual(suggestRatio(hist, "c", { kind: "account", id: "s" }, 0), { pct: 40, months: 12 });
assert.deepEqual(suggestRatio(hist, "c", { kind: "total", total: "revenue" }, 0), { pct: 40, months: 12 });
// ---- forecast: ratio override and seasonality
const accounts: AccountSeries[] = hist.accounts.map(a => ({ id: a.id, name: a.id === "s" ? "Sales" : "Cost", category: a.category, values: a.values }))
  .concat([{ id: "k", name: "Commission", category: "Expenses", values: flat(5) }]);
const d = { ...defaultDrivers("base"), accountOverrides: { k: { mode: "ratio" as const, base: { kind: "account" as const, id: "s" }, pct: 10, lagMonths: 1 } } };
const f = forecast(histMonths, accounts, { cash: 0, ar: 0, ap: 0 }, d);
const k = f.lines.find(l => l.id === "k")!;
assert.equal(k.values[0], 10); // Jan 2026 commission on Dec 2025 actual sales of 100
assert.equal(k.values[1], round(f.lines.find(l => l.id === "s")!.values[0]! * 0.1));
const idx = seasonalIndex({ mode: "history" }, histMonths, accounts)!;
assert.equal(Math.round(idx[0]! * 1300), 2400);
const fs = forecast(histMonths, accounts, { cash: 0, ar: 0, ap: 0 }, { ...defaultDrivers("base"), seasonality: { mode: "history" } });
const sv = fs.lines.find(l => l.id === "s")!.values;
assert.ok(sv[0]! > sv[1]! * 1.8, `January should be about twice February: ${sv[0]} vs ${sv[1]}`);
const cv = fs.lines.find(l => l.id === "c")!.values;
assert.ok(cv[0]! > cv[1]! * 1.8, "cost of goods follows the seasonal revenue");
function round(n: number) { return Math.round(n * 100) / 100; }
console.log("PASS fpa drivers");
// ---- general ledger vendor seeding
import("./ledger").then(({ vendorLinesFromGl }) => {
  const months = Array.from({ length: 12 }, (_, i) => `2025-${String(i + 1).padStart(2, "0")}`);
  const col = (k: string) => ({ ColTitle: k, MetaData: [{ Name: "ColKey", Value: k }] });
  const row = (d: string, name: string, vend: string, amt: string) => ({ type: "Data", ColData: [{ value: d }, { value: name }, { value: vend }, { value: amt }] });
  const gl = { Columns: { Column: [col("tx_date"), col("name"), col("vend_name"), col("subt_nat_amount")] }, Rows: { Row: [{ Header: {}, Rows: { Row: [
    row("Beginning Balance", "", "", "0"), row("2025-01-05", "Acme", "Acme", "100.10"), row("2025-01-20", "Acme", "Acme", "50"),
    row("2025-03-02", "", "", "30"), row("2026-01-02", "Acme", "Acme", "999"), row("2025-02-01", "Joe", "", "70"),
    ...Array.from({ length: 13 }, (_, i) => row("2025-06-01", `V${i}`, `V${i}`, "1")),
  ] } }] } };
  const v = vendorLinesFromGl(gl, months, "t")!;
  assert.equal(v[0]!.label, "Acme"); assert.deepEqual((v[0] as { amounts: number[] }).amounts.slice(0, 2), [150.1, 0]);
  assert.equal(v[1]!.label, "Joe"); assert.equal(v[2]!.label, "No vendor named");
  assert.equal(v.length, 13); assert.equal(v[12]!.label, "Other vendors (4)");
  assert.equal(vendorLinesFromGl({}, months), null);
  console.log("PASS fpa ledger vendor seeding");
});
