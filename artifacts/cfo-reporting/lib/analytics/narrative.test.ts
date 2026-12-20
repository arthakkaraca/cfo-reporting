import assert from "node:assert/strict";
import { draftNarrative, pnlSummary } from "./narrative";
import type { AnalyticsSnapshot } from "./engine";
const months = Array.from({ length: 24 }, (_, i) => new Date(Date.UTC(2024, 11 + i, 1)).toISOString().slice(0, 7)); // 2024-12 .. 2026-11
const flat = (v: number) => months.map(() => v);
const s: AnalyticsSnapshot = { version: 1, refreshedAt: "", currency: "USD", basis: "Accrual", fyStartMonth: 1, lastClosedMonth: "2026-11", months,
  accounts: [
    { id: "1", name: "Sales", category: "Income", values: months.map((_, i) => (i >= 12 ? 1200 : 1000)) },
    { id: "2", name: "Materials", category: "COGS", values: flat(400) },
    { id: "3", name: "Rent", category: "Expenses", values: flat(300) },
    { id: "4", name: "Marketing", category: "Expenses", values: months.map((_, i) => (i >= 12 ? 150 : 100)) },
    { id: "5", name: "Interest expense", category: "OtherExpenses", values: flat(50) },
  ], bs: [], customers: null, products: null, vendors: null, arAging: null };
const p = pnlSummary(s)!;
assert.equal(p.ytdMonths, 11); assert.equal(p.hasPriorYear, true);
const L = (k: string) => p.lines.find(l => l.key === k)!;
assert.deepEqual([L("revenue").month, L("revenue").monthPy, L("revenue").ytd, L("revenue").ytdPy], [1200, 1000, 13200, 11000]);
assert.equal(L("operatingIncome").ytd, 13200 - 4400 - 3300 - 1650);
assert.equal(L("netIncome").ytd, 13200 - 4400 - 3300 - 1650 - 550);
assert.equal(L("netIncome").ytdPy, 11000 - 4400 - 3300 - 1100 - 550);
const n = draftNarrative(s);
assert.deepEqual(n.map(x => x.key), ["revenue", "cogs", "opex", "operatingIncome", "other", "netIncome"]);
const t = Object.fromEntries(n.map(x => [x.key, x.text]));
assert.match(t.revenue!, /November 2026 was \$1,200, up 20\.0% \(\$200\) from November 2025/);
assert.match(t.revenue!, /Year to date \(11 months from January 2026\), revenue totaled \$13,200, up 20\.0% \(\$2,200\)/);
assert.match(t.cogs!, /gross margin improved to 66\.7% from 60\.0%/);
assert.match(t.opex!, /Marketing \(\+\$550, \+50\.0%\)/);
assert.match(t.netIncome!, /an improvement of \$1,650/);
assert.match(t.netIncome!, /revenue added \$2,200; operating expenses took away \$550/);
// Fewer than 13 months: no prior-year claims.
const short = { ...s, months: months.slice(-6), accounts: s.accounts.map(a => ({ ...a, values: a.values.slice(-6) })) };
const ns = draftNarrative(short);
assert.ok(!ns.some(x => /last year|from November 2025/.test(x.text.replace("A prior-year comparison needs at least 12 more months of history.", ""))));
console.log("PASS analytics narrative");
for (const x of n) console.log(`\n[${x.title}] ${x.text}`);
