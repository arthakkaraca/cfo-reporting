import { AccountingError } from "../accounting/errors";
import type { Period, PeriodKey } from "./types";
export function validateMonth(month: unknown): string {
  if (typeof month !== "string" || !/^(?:19|20|21)\d{2}-(?:0[1-9]|1[0-2])$/.test(month)) {
    throw new AccountingError(400, "invalid_month", "Select a reporting month between 1900 and 2199.");
  }
  return month;
}
export function completedMonth(now = new Date()): string {
  const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  return date.toISOString().slice(0, 7);
}
export function reportingPeriods(month: string, fiscalStart = 1): Record<PeriodKey, Period> {
  validateMonth(month);
  if (!Number.isInteger(fiscalStart) || fiscalStart < 1 || fiscalStart > 12) throw new Error("Invalid fiscal year start.");
  const [year, m] = month.split("-").map(Number) as [number, number];
  const range = (y: number, index: number): Period => ({
    start: new Date(Date.UTC(y, index, 1)).toISOString().slice(0, 10),
    end: new Date(Date.UTC(y, index + 1, 0)).toISOString().slice(0, 10),
  });
  return {
    current: range(year, m - 1), priorMonth: range(year, m - 2), priorYear: range(year - 1, m - 1),
    ytd: { start: `${year - (m < fiscalStart ? 1 : 0)}-${String(fiscalStart).padStart(2, "0")}-01`, end: range(year, m - 1).end },
  };
}