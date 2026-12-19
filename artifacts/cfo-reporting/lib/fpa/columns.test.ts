import assert from "node:assert/strict";
import { aggregate, buildColumns, fiscalPosition } from "./columns";
const months = Array.from({ length: 14 }, (_, i) => new Date(Date.UTC(2026, 11 + i, 1)).toISOString().slice(0, 7)); // Dec 26 .. Jan 28
const labels = (o: any, fy = 1) => buildColumns(months, fy, o).map(c => c.label);
assert.deepEqual(labels({ month: false, quarter: true, annual: false }), ["Q4 FY2026 (1 mo)", "Q1 FY2027", "Q2 FY2027", "Q3 FY2027", "Q4 FY2027", "Q1 FY2028 (1 mo)"]);
assert.deepEqual(labels({ month: false, quarter: false, annual: true }), ["FY2026 (1 mo)", "FY2027", "FY2028 (1 mo)"]);
const mixed = buildColumns(months, 1, { month: true, quarter: true, annual: true });
assert.deepEqual(mixed.slice(0, 4).map(c => c.label), ["Dec 26", "Q4 FY2026 (1 mo)", "FY2026 (1 mo)", "Jan 27"]);
assert.equal(mixed.filter(c => c.kind === "month").length, 14);
assert.deepEqual(buildColumns(months, 1, { month: false, quarter: true, annual: false })[1]!.idx, [1, 2, 3]);
assert.equal(buildColumns(months, 1, { month: false, quarter: false, annual: false }).length, 14, "nothing ticked falls back to months");
// Fiscal year starting July.
assert.deepEqual(fiscalPosition("2027-01", 7), { fy: 2026, q: 3, fyName: "FY26–27" });
assert.deepEqual(labels({ month: false, quarter: false, annual: true }, 7), ["FY26–27 (7 mo)", "FY27–28 (7 mo)"]);
// Aggregation.
const v = [10, 20, 30, 40];
assert.equal(aggregate(v, [1, 2, 3], "sum"), 90); assert.equal(aggregate(v, [1, 2, 3], "first"), 20); assert.equal(aggregate(v, [1, 2, 3], "last"), 40);
console.log("PASS fpa columns");
