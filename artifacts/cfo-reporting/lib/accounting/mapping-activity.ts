import { z } from "zod";
import { decimal, units } from "../financial/decimal";
import { periodKeys, type FinancialSnapshot } from "../financial/types";
import { reportingPeriods } from "../financial/periods";
import { isEligibleAccount } from "./statement-types";
import type { AccountView } from "./types";

const amount = z.string().refine(value => {
  try { units(value); return true; } catch { return false; }
});
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value =>
  !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value);
const report = z.object({
  period: z.object({ start: date, end: date }),
  basis: z.enum(["Cash", "Accrual"]), currency: z.string().regex(/^[A-Z]{3}$/),
  generatedAt: z.string().min(1), noReportData: z.boolean(), netIncome: amount.nullable(),
  totals: z.record(z.string(), amount),
  accounts: z.array(z.object({
    qboAccountId: z.string().min(1), name: z.string(),
    category: z.enum(["Income", "COGS", "Expenses", "OtherIncome", "OtherExpenses"]), amount,
  })),
}).refine(value => value.period.start <= value.period.end &&
  new Set(value.accounts.map(a => a.qboAccountId)).size === value.accounts.length &&
  (!value.noReportData || value.accounts.length === 0));
const snapshotSchema = z.object({
  version: z.literal(1), month: z.string().regex(/^(?:19|20|21)\d{2}-(0[1-9]|1[0-2])$/),
  basis: z.enum(["Cash", "Accrual"]), fiscalYearStartMonth: z.number().int().min(1).max(12),
  reports: z.object({ current: report, priorMonth: report, priorYear: report, ytd: report }),
}).refine(value => periodKeys.every(p => value.reports[p].basis === value.basis &&
  value.reports[p].currency === value.reports.current.currency) &&
  value.reports.ytd.period.end === value.reports.current.period.end &&
  value.reports.current.period.end.slice(0, 7) === value.month);

export function validMappingSnapshot(payload: unknown, month: string): FinancialSnapshot | null {
  const result = snapshotSchema.safeParse(payload);
  if (!result.success || result.data.month !== month) return null;
  const expected = reportingPeriods(month, result.data.fiscalYearStartMonth);
  return periodKeys.every(p => expected[p].start === result.data.reports[p].period.start &&
    expected[p].end === result.data.reports[p].period.end) ? result.data : null;
}

export type MappingActivity = {
  snapshot: { month: string; fetchedAt: string; start: string; end: string; currency: string; basis: string } | null;
  amounts: Record<string, string | null>;
  summary: {
    accounts: number; withActivity: number | null; mappedWithActivity: number | null;
    unmappedWithActivity: number | null; unmappedAbsoluteAmount: string | null; unavailableAccounts: number;
  };
  skippedSnapshots: number;
};
export type MappingView = "unmappedActivity" | "allActivity" | "unmapped" | "all";
export type ActivityAccount = Pick<AccountView, "id" | "qboAccountId" | "accountType" | "classification" | "reportLineId"> & { integrationId: string };

export function buildMappingActivity(
  accounts: ActivityAccount[], integrationId: string | null,
  saved: { snapshot: FinancialSnapshot; fetchedAt: string } | null, skippedSnapshots = 0,
): MappingActivity {
  const eligible = accounts.filter(a => isEligibleAccount(a, "PROFIT_AND_LOSS"));
  const source = new Map(saved?.snapshot.reports.ytd.accounts.map(a => [a.qboAccountId, a.amount]) ?? []);
  // As in Management P&L, absent IDs in a valid report have zero activity.
  // Missing snapshots and accounts belonging to another integration do not.
  const amounts = Object.fromEntries(eligible.map(a => [a.id,
    saved && a.integrationId === integrationId ? source.get(a.qboAccountId) ?? "0" : null]));
  const active = eligible.filter(a => hasActivity(amounts[a.id]));
  let unmapped = 0n;
  for (const a of active) if (!a.reportLineId) unmapped += absoluteUnits(amounts[a.id]!);
  const ytd = saved?.snapshot.reports.ytd;
  return {
    snapshot: saved && ytd ? {
      month: saved.snapshot.month, fetchedAt: saved.fetchedAt, start: ytd.period.start, end: ytd.period.end,
      currency: ytd.currency, basis: saved.snapshot.basis,
    } : null,
    amounts, skippedSnapshots,
    summary: {
      accounts: eligible.length, withActivity: saved ? active.length : null,
      mappedWithActivity: saved ? active.filter(a => !!a.reportLineId).length : null,
      unmappedWithActivity: saved ? active.filter(a => !a.reportLineId).length : null,
      unmappedAbsoluteAmount: saved ? decimal(unmapped) : null,
      unavailableAccounts: eligible.filter(a => amounts[a.id] === null).length,
    },
  };
}
export function absoluteUnits(value: string) { const n = units(value); return n < 0n ? -n : n; }
export function hasActivity(value: string | null | undefined) { return value != null && absoluteUnits(value) > 0n; }
export function matchesMappingView(account: Pick<AccountView, "reportLineId">, value: string | null | undefined, view: MappingView) {
  return (view !== "unmapped" && view !== "unmappedActivity" || !account.reportLineId) &&
    (view !== "unmappedActivity" && view !== "allActivity" || hasActivity(value));
}
export function compareActivity(a: string | null | undefined, b: string | null | undefined) {
  if (a == null) return b == null ? 0 : 1;
  if (b == null) return -1;
  const x = absoluteUnits(a), y = absoluteUnits(b);
  return x > y ? -1 : x < y ? 1 : 0;
}

// Exact decimal formatting, including negative and sub-cent nonzero amounts.
export function activityMoney(value: string | null | undefined, currency = "USD"): string {
  if (value == null) return "Unavailable";
  const n = units(value), absolute = absoluteUnits(value);
  const roundedCents = (absolute + 500_000n) / 1_000_000n;
  const whole = (roundedCents / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const symbol = currency === "USD" ? "$" : `${currency} `;
  if (absolute > 0n && roundedCents === 0n) return `${n < 0n ? "-" : "+"}<${symbol}0.01`;
  return `${n < 0n ? "-" : ""}${symbol}${whole}.${(roundedCents % 100n).toString().padStart(2, "0")}`;
}