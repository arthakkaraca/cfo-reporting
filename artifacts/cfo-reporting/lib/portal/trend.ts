// Trailing 12-month trend from QBO P&L-by-month and Balance-Sheet-by-month reports. Pure.
import { groupTotal, type ReportTable } from "../report-packs/qbo-table";
import type { TrendPoint } from "./types";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function trailingMonths(month: string, count = 12): { month: string; start: string; end: string }[] {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return Array.from({ length: count }, (_, i) => {
    const first = new Date(Date.UTC(y, m - count + i, 1)), last = new Date(Date.UTC(y, m - count + i + 1, 0));
    return { month: first.toISOString().slice(0, 7), start: first.toISOString().slice(0, 10), end: last.toISOString().slice(0, 10) };
  });
}

export function computeTrend(month: string, pl: ReportTable, bs: ReportTable): TrendPoint[] {
  const colByEnd = (t: ReportTable, end: string) => t.columns.findIndex(c => c.endDate === end);
  const plNoData = pl.noData, bsNoData = bs.noData;
  return trailingMonths(month).map(({ month: m, end }) => {
    const pc = colByEnd(pl, end), bc = colByEnd(bs, end);
    const p = (g: string) => (pc >= 0 ? groupTotal(pl, g, pc) ?? (g === "GrossProfit" ? null : 0) : plNoData ? 0 : null);
    const b = (g: string) => (bc >= 0 ? groupTotal(bs, g, bc) ?? 0 : bsNoData ? 0 : null);
    const revenue = p("Income");
    const cogs = pc >= 0 ? groupTotal(pl, "COGS", pc) ?? 0 : 0;
    const grossProfit = pc >= 0 ? groupTotal(pl, "GrossProfit", pc) ?? (revenue === null ? null : revenue - cogs) : revenue === null ? null : revenue - cogs;
    return { month: m, label: `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(2, 4)}`, revenue, grossProfit, netIncome: p("NetIncome"), cash: b("BankAccounts"), ar: b("AR"), ap: b("AP") };
  });
}
