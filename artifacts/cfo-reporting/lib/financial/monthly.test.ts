import test from "node:test";
import assert from "node:assert/strict";
import { normalizeBalanceSheet, retrieveMonthlyBundle, type NativeReader } from "./monthly-normalizer";
import { runMonthlyJob, type MonthlyWorker } from "./monthly-runner";
import { WorkerError, type Lease } from "./worker/policy";
import { AccountingError } from "../accounting/errors";
import { exactDifference, exactMoney } from "./monthly-money";

const data = (id: string | null, name: string, amount: string, group?: string) =>
  ({ type: "Data", ...(group ? { group } : {}), ColData: [{ value: name, ...(id ? { id } : {}) }, { value: amount }] });
const section = (group: string, rows: unknown[], amount: string) =>
  ({ type: "Section", group, Rows: { Row: rows }, Summary: { ColData: [{ value: `Total ${group}` }, { value: amount }] } });
export function nativeFixture(type: "ProfitAndLoss" | "BalanceSheet", end = "2026-09-30", start = "2026-09-01", basis = "Accrual") {
  return { Header: { ReportName: type, ReportBasis: basis, StartPeriod: start, EndPeriod: end,
    Currency: "USD", Time: "2026-10-01T12:00:00Z", SummarizeColumnsBy: "Total" },
    Columns: { Column: [{ ColType: "Account" }, { ColType: "Money" }] },
    Rows: { Row: type === "ProfitAndLoss" ? [
      section("Income", [data("income", "Sales", "100.12345678")], "100.12345678"),
      section("COGS", [data("cogs", "Direct costs", "25.12345678")], "25.12345678"),
      section("Expenses", [data("expense", "Expenses", "15")], "15"),
      section("NetIncome", [], "60"),
    ] : [
      section("Assets", [data("cash", "Cash", "100")], "100"),
      section("LiabilitiesAndEquity", [
        section("Liabilities", [data("loan", "Loan", "40")], "40"),
        section("Equity", [data("capital", "Capital", "50"), data(null, "Net Income", "10", "NetIncome")], "60"),
      ], "100"),
    ] } };
}
const reader: NativeReader = async (resource, p = {}) => nativeFixture(
  resource === "reports/BalanceSheet" ? "BalanceSheet" : "ProfitAndLoss", p.end_date, p.start_date, p.accounting_method);

test("UI preserves large exact amounts and never rounds reconciliation differences to zero", () => {
  assert.equal(exactMoney("9999999999999999.12345678", "USD"), "$9,999,999,999,999,999.12345678");
  assert.equal(exactMoney("-0.01", "USD"), "-$0.01");
  assert.equal(exactDifference("9999999999999999.12345678", "9999999999999999.12345677"), "0.00000001");
  assert.equal(exactDifference("100.00000000", "100"), "0");
  assert.equal(exactDifference(null, "100"), null);
});

test("native P&L retrieves and reconciles all four required periods with exact decimals", async () => {
  const calls: Record<string, string>[] = [];
  const statements = await retrieveMonthlyBundle(async (r, p) => { calls.push(p!); return reader(r, p); },
    "PROFIT_AND_LOSS", "2026-09", "Accrual", 4);
  assert.equal(statements.length, 4);
  assert.deepEqual(calls.map(p => [p.start_date, p.end_date]), [
    ["2026-09-01", "2026-09-30"], ["2026-08-01", "2026-08-31"],
    ["2025-09-01", "2025-09-30"], ["2026-04-01", "2026-09-30"],
  ]);
  assert.equal(statements[0]!.lines[0]!.reportedAmount, "100.12345678");
  assert.equal(statements[0]!.lines.at(-1)!.calculatedAmount, "60");
  assert(statements.every(s => s.qualityStatus === "RECONCILED" && s.accountingBasis === "Accrual"));
});
test("native Balance Sheet retrieves month-end on cash basis and retains explicit system equity", async () => {
  const bundle = await retrieveMonthlyBundle(reader, "BALANCE_SHEET", "2026-09", "Cash", 1);
  assert.equal(bundle.length, 1); assert.equal(bundle[0]!.periodKind, "AS_OF");
  assert.equal(bundle[0]!.periodStart, null); assert.equal(bundle[0]!.accountingBasis, "Cash");
  assert(bundle[0]!.lines.some(l => l.rowKind === "SYSTEM" && l.reportedAmount === "10"));
  assert.equal(bundle[0]!.lines.at(-1)!.calculatedAmount, "100");
});
test("parent account totals are de-duplicated instead of summing parents and descendants", () => {
  const report = nativeFixture("BalanceSheet");
  const parent = { type: "Section", Header: { ColData: [{ value: "Bank", id: "parent" }, { value: "20" }] },
    Rows: { Row: [data("child", "Savings", "80")] }, Summary: { ColData: [{ value: "Bank total" }, { value: "100" }] } };
  report.Rows.Row[0] = section("Assets", [parent], "100");
  const lines = normalizeBalanceSheet(report, "2026-09-30", "Accrual");
  assert.equal(lines.find(l => l.qboAccountId === "parent")?.reportedAmount, "20");
  assert.equal(lines.find(l => l.qboAccountId === "child")?.reportedAmount, "80");
});
test("rejects unbalanced Balance Sheet and contradictory section totals", () => {
  const report = nativeFixture("BalanceSheet");
  report.Rows.Row[0] = section("Assets", [data("cash", "Cash", "101")], "101");
  assert.throws(() => normalizeBalanceSheet(report, "2026-09-30", "Accrual"));
});
test("rejects account-name matching, duplicated account IDs and missing native controls", () => {
  for (const rows of [
    [data(null, "Cash", "100")], [data("cash", "Cash", "50"), data("cash", "Cash", "50")],
  ]) {
    const report = nativeFixture("BalanceSheet"); report.Rows.Row[0] = section("Assets", rows, "100");
    assert.throws(() => normalizeBalanceSheet(report, "2026-09-30", "Accrual"));
  }
  const report = nativeFixture("BalanceSheet"); report.Rows.Row.pop();
  assert.throws(() => normalizeBalanceSheet(report, "2026-09-30", "Accrual"));
});
test("rejects no-data native controls rather than fabricating a reconciled zero report", async () => {
  await assert.rejects(retrieveMonthlyBundle(async (r, p = {}) => {
    const f = nativeFixture("ProfitAndLoss", p.end_date, p.start_date);
    return { ...f, Header: { ...f.Header, Option: [{ Name: "NoReportData", Value: "true" }] },
      Columns: { Column: [{ ColType: "Account" }] }, Rows: { Row: [] } };
  }, "PROFIT_AND_LOSS", "2026-09", "Accrual", 1));
});
test("rejects basis, currency and source header mismatches", async () => {
  for (const change of [{ ReportBasis: "Cash" }, { Currency: "invalid" }, { EndPeriod: "2026-08-31" }]) {
    await assert.rejects(retrieveMonthlyBundle(async (r, p) => {
      const report = await reader(r, p) as ReturnType<typeof nativeFixture>;
      return { ...report, Header: { ...report.Header, ...change } };
    }, "BALANCE_SHEET", "2026-09", "Accrual", 1));
  }
});
test("rejects P&L mismatches before publication", async () => {
  await assert.rejects(retrieveMonthlyBundle(async (r, p) => {
    const report = await reader(r, p) as ReturnType<typeof nativeFixture>;
    report.Rows.Row[3] = section("NetIncome", [], "61"); return report;
  }, "PROFIT_AND_LOSS", "2026-09", "Accrual", 1), /reconcile/);
});

const lease: Lease = { id: "lease", generation: 1n, attempt: 1 };
function fakeWorker(overrides: Partial<MonthlyWorker> = {}) {
  const events: string[] = [];
  const worker: MonthlyWorker = {
    async claim(actor, job) { events.push(`claim:${actor}:${job}`); return lease; },
    async publish(_actor, _job, _lease, bundle) { events.push(`publish:${bundle.length}`); },
    async fail(_actor, _job, _lease, failure) { events.push(`fail:${failure}`); },
    ...overrides,
  };
  return { worker, events };
}
test("orchestration claims before any provider I/O and publishes only complete bundles", async () => {
  const { worker, events } = fakeWorker();
  await runMonthlyJob(worker, "verified-clerk", "job-1", "2026-09", "Accrual", "PROFIT_AND_LOSS",
    async () => { events.push("source"); return { reader, fiscalStart: 1 }; });
  assert.deepEqual(events, ["claim:verified-clerk:job-1", "source", "publish:4"]);
});
test("concurrent or exhausted claim never contacts QBO", async () => {
  const { worker } = fakeWorker({ async claim() { return null; } });
  await assert.rejects(runMonthlyJob(worker, "actor", "job", "2026-09", "Cash", "BALANCE_SHEET",
    async () => { assert.fail("provider must not run"); }));
});
test("failed reconciliation is not published and last usable data is not deleted", async () => {
  const { worker, events } = fakeWorker();
  await assert.rejects(runMonthlyJob(worker, "actor", "job", "2026-09", "Cash", "BALANCE_SHEET",
    async () => { throw new AccountingError(422, "reconciliation_failed", "Mismatch"); }));
  assert.deepEqual(events, ["claim:actor:job", "fail:RECONCILIATION_FAILED"]);
});
test("429 uses retry controls; reconnect failure requires explicit reconnect", async () => {
  for (const [error, expected] of [
    [new AccountingError(429, "financial_provider_unavailable", "Retry later"), "RETRYABLE"],
    [new AccountingError(409, "qbo_reconnect_required", "Reconnect"), "RECONNECT_REQUIRED"],
  ] as const) {
    const { worker, events } = fakeWorker();
    await assert.rejects(runMonthlyJob(worker, "actor", "job", "2026-09", "Cash", "BALANCE_SHEET", async () => { throw error; }));
    assert(events.includes(`fail:${expected}`));
  }
});
test("ambiguous publication commit is never relabeled failed or automatically retried", async () => {
  const { worker, events } = fakeWorker({ async publish() { throw new WorkerError("COMMIT_OUTCOME_UNKNOWN"); } });
  await assert.rejects(runMonthlyJob(worker, "actor", "job", "2026-09", "Accrual", "BALANCE_SHEET",
    async () => ({ reader, fiscalStart: 1 })), /COMMIT_OUTCOME_UNKNOWN/);
  assert.deepEqual(events, ["claim:actor:job"]);
});
test("revoked authority and expired lease cannot be masked by failure-state handling", async () => {
  const { worker, events } = fakeWorker({
    async publish() { throw new WorkerError("STALE_OR_EXPIRED_LEASE"); },
    async fail() { throw new WorkerError("AUTHORITY_OR_SOURCE_CHANGED"); },
  });
  await assert.rejects(runMonthlyJob(worker, "actor", "job", "2026-09", "Accrual", "BALANCE_SHEET",
    async () => ({ reader, fiscalStart: 1 })), /STALE_OR_EXPIRED_LEASE/);
  assert.equal(events.length, 1);
});
