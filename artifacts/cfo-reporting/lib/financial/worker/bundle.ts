import { reportingPeriods } from "../periods";
import { invariant, type Basis, type Job, workerPolicy } from "./policy";

export type Line = {
  lineKey: string; sourcePath: string; rowKind: "ACCOUNT" | "SYSTEM" | "CONTROL";
  qboAccountId: string | null; sourceName: string; sectionCode: string | null;
  controlKey: string | null; reportedAmount: string | null; calculatedAmount: string | null;
};
export type Statement = {
  periodKind: "MONTHLY" | "FISCAL_YTD" | "AS_OF"; periodMonth: string;
  periodStart: string | null; periodEnd: string; currency: string;
  fiscalYearStartMonth: number; sourceGeneratedAt: string; capturedAt: string;
  parserVersion: string; qualityStatus: string; noReportData: boolean;
  accountingBasis: Basis;
  sourceReport: Record<string, unknown>; lines: Line[];
};
type BundleScope = Pick<Job, "reportingMonth" | "statementType" | "accountingBasis">;
export function expectedPeriods(job: Pick<Job, "reportingMonth" | "statementType">, fiscalStart: number) {
  const periods = reportingPeriods(job.reportingMonth.slice(0, 7), fiscalStart);
  if (job.statementType === "BALANCE_SHEET") return [{ kind: "AS_OF", month: job.reportingMonth, start: null, end: periods.current.end }];
  return [
    ...[periods.current, periods.priorMonth, periods.priorYear].map(p => ({ kind: "MONTHLY", month: p.start, start: p.start, end: p.end })),
    { kind: "FISCAL_YTD", month: job.reportingMonth, start: periods.ytd.start, end: periods.ytd.end },
  ];
}
function amount(value: string | null, digits: number): bigint {
  invariant(typeof value === "string" && new RegExp(`^-?\\d{1,${digits}}(?:\\.\\d{1,8})?$`).test(value), "INVALID_DECIMAL");
  const negative = value.startsWith("-");
  const [whole = "0", fraction = ""] = value.replace(/^-/, "").split(".");
  return (negative ? -1n : 1n) * (BigInt(whole) * 100_000_000n + BigInt(fraction.padEnd(8, "0")));
}
export function validateBundle(job: BundleScope, bundle: Statement[]) {
  invariant(Array.isArray(bundle) && bundle.length === (job.statementType === "PROFIT_AND_LOSS" ? 4 : 1), "INCOMPLETE_BUNDLE");
  const first = bundle[0]!;
  invariant(/^[A-Z]{3}$/.test(first.currency), "INVALID_CURRENCY");
  const periods = expectedPeriods(job, first.fiscalYearStartMonth);
  const seen = new Set<string>();
  for (const s of bundle) {
    invariant(s.qualityStatus === "RECONCILED" && s.noReportData === false, "RECONCILIATION_REQUIRED");
    invariant(s.currency === first.currency && s.fiscalYearStartMonth === first.fiscalYearStartMonth &&
      s.accountingBasis === job.accountingBasis && ["Cash", "Accrual"].includes(s.accountingBasis), "MIXED_BUNDLE");
    const key = `${s.periodKind}:${s.periodMonth}`;
    invariant(!seen.has(key) && periods.some(p => p.kind === s.periodKind && p.month === s.periodMonth && p.start === s.periodStart && p.end === s.periodEnd), "INVALID_PERIOD_BUNDLE");
    seen.add(key);
    invariant(Number.isFinite(Date.parse(s.sourceGeneratedAt)) && Number.isFinite(Date.parse(s.capturedAt)) &&
      s.parserVersion.length >= 1 && s.parserVersion.length <= 100, "INVALID_SOURCE_METADATA");
    invariant(s.sourceReport && !Array.isArray(s.sourceReport) &&
      Buffer.byteLength(JSON.stringify(s.sourceReport)) <= 10_000_000, "INVALID_SOURCE_PAYLOAD");
    const header = s.sourceReport.Header as Record<string, unknown> | undefined;
    invariant(header && header.ReportName === (job.statementType === "PROFIT_AND_LOSS" ? "ProfitAndLoss" : "BalanceSheet") &&
      header.ReportBasis === s.accountingBasis && header.Currency === s.currency &&
      header.EndPeriod === s.periodEnd && (job.statementType === "BALANCE_SHEET" || header.StartPeriod === s.periodStart) &&
      header.Time === s.sourceGeneratedAt, "SOURCE_HEADER_MISMATCH");
    invariant(Array.isArray(s.lines) && s.lines.length > 0 && s.lines.length <= workerPolicy.maxLines, "INVALID_LINE_COUNT");
    const controls = new Map<string, bigint>(), accounts = new Set<string>(), keys = new Set<string>();
    let net = 0n, assets = 0n, liabilities = 0n, equity = 0n;
    for (const l of s.lines) {
      invariant(typeof l.lineKey === "string" && l.lineKey.length >= 1 && l.lineKey.length <= 300 &&
        !keys.has(l.lineKey) && typeof l.sourcePath === "string" && l.sourcePath.length >= 1 && l.sourcePath.length <= 2000 &&
        typeof l.sourceName === "string" && l.sourceName.length >= 1 && l.sourceName.length <= 1000, "INVALID_LINE");
      keys.add(l.lineKey);
      if (l.rowKind === "CONTROL") {
        invariant(l.controlKey && /^[A-Z][A-Z0-9_]{0,99}$/.test(l.controlKey) &&
          !controls.has(l.controlKey) && l.qboAccountId === null && l.sectionCode === null, "INVALID_CONTROL");
        const reported = amount(l.reportedAmount, 16), calculated = amount(l.calculatedAmount, 24);
        invariant(reported === calculated, "RECONCILIATION_REQUIRED");
        controls.set(l.controlKey, calculated);
      } else {
        invariant(l.calculatedAmount === null && l.controlKey === null, "INVALID_ACCOUNT");
        if (l.rowKind === "ACCOUNT") {
          invariant(l.qboAccountId && l.qboAccountId.length <= 200 && !accounts.has(l.qboAccountId), "INVALID_ACCOUNT");
          accounts.add(l.qboAccountId);
        } else invariant(l.rowKind === "SYSTEM" && job.statementType === "BALANCE_SHEET" &&
          l.qboAccountId === null && l.sectionCode === "Equity", "INVALID_SYSTEM_ROW");
        const value = amount(l.reportedAmount, 16);
        if (job.statementType === "PROFIT_AND_LOSS") {
          invariant(["Income", "COGS", "Expenses", "OtherIncome", "OtherExpenses"].includes(l.sectionCode!), "INVALID_SECTION");
          net += ["Income", "OtherIncome"].includes(l.sectionCode!) ? value : -value;
        } else {
          invariant(["Assets", "Liabilities", "Equity"].includes(l.sectionCode!), "INVALID_SECTION");
          if (l.sectionCode === "Assets") assets += value;
          if (l.sectionCode === "Liabilities") liabilities += value;
          if (l.sectionCode === "Equity") equity += value;
        }
      }
    }
    if (job.statementType === "PROFIT_AND_LOSS") invariant(controls.get("PL_NET_INCOME") === net, "RECONCILIATION_REQUIRED");
    else invariant(assets === liabilities + equity && controls.get("BS_TOTAL_ASSETS") === assets &&
      controls.get("BS_LIABILITIES_EQUITY") === liabilities + equity, "RECONCILIATION_REQUIRED");
  }
  return periods;
}
