// KPI summary for a report pack. Pure: inputs are already-fetched QBO data.
import { columnFor, groupTotal, totalColumn, type ReportTable } from "./qbo-table";

export type PeriodTotals = Record<string, string>; // native QBO P&L section totals, e.g. { Income: "1000.00", NetIncome: "50" }
export type KpiFormat = "money" | "percent" | "days" | "ratio" | "months";
export type Kpi = { section: string; name: string; value: number | null; format: KpiFormat; compare?: number | null; compareLabel?: string; note?: string };

const n = (t: PeriodTotals | undefined, key: string): number | null => {
  const v = t?.[key];
  if (v === undefined) return null;
  const x = Number(v);
  return Number.isFinite(x) ? x : null;
};
const ratio = (a: number | null, b: number | null) => (a === null || b === null || b === 0 ? null : a / b);
const growth = (now: number | null, before: number | null) => (now === null || before === null || before === 0 ? null : (now - before) / Math.abs(before));
const daysInMonth = (monthEnd: string) => Number(monthEnd.slice(8, 10));

export function agingTotal(table: ReportTable | null): number | null {
  if (!table || table.noData) return table ? 0 : null;
  const col = totalColumn(table);
  const grand = table.rows.find(r => r.kind === "summary" && (r.group === "GrandTotal" || /^total$/i.test(r.label)) && r.depth === 0)
    ?? [...table.rows].reverse().find(r => r.kind === "summary" && r.depth === 0);
  return grand ? grand.values[col] ?? null : null;
}
/** Share of the aging total that is more than 60 days past due (columns titled 61-90 / 91 and over). */
export function agingOver60(table: ReportTable | null): number | null {
  if (!table || table.noData) return null;
  const total = agingTotal(table);
  const grand = [...table.rows].reverse().find(r => r.kind === "summary" && r.depth === 0);
  if (!grand || !total) return null;
  let over = 0;
  table.columns.forEach((c, i) => { if (/61|91|over/i.test(c.title) && !/^total$/i.test(c.title)) over += grand.values[i] ?? 0; });
  return over / total;
}

export function computeKpis(input: {
  monthEnd: string; priorMonthEnd: string;
  current: PeriodTotals; priorMonth: PeriodTotals; priorYear: PeriodTotals; ytd: PeriodTotals;
  balanceSheet: ReportTable | null; ar: ReportTable | null; ap: ReportTable | null;
  ebitda?: { current: number | null; ytd: number | null } | null;
}): Kpi[] {
  const { current, priorMonth, priorYear, ytd } = input;
  const rev = n(current, "Income"), revPM = n(priorMonth, "Income"), revPY = n(priorYear, "Income"), revYtd = n(ytd, "Income");
  const gp = n(current, "GrossProfit") ?? (rev !== null ? rev - (n(current, "COGS") ?? 0) : null);
  const gpYtd = n(ytd, "GrossProfit") ?? (revYtd !== null ? revYtd - (n(ytd, "COGS") ?? 0) : null);
  const opInc = n(current, "NetOperatingIncome"), ni = n(current, "NetIncome"), niYtd = n(ytd, "NetIncome");
  const cogs = n(current, "COGS") ?? 0, opex = n(current, "Expenses") ?? 0;
  const days = daysInMonth(input.monthEnd);

  const bs = input.balanceSheet;
  const cur = bs ? columnFor(bs, input.monthEnd) : -1;
  const prev = bs ? bs.columns.findIndex(c => c.endDate === input.priorMonthEnd) : -1;
  const g = (group: string, col: number) => (bs && col >= 0 ? groupTotal(bs, group, col) : null);
  const cash = g("BankAccounts", cur), cashPrev = g("BankAccounts", prev);
  const currentAssets = g("CurrentAssets", cur), currentLiabilities = g("CurrentLiabilities", cur);
  const arBs = g("AR", cur), apBs = g("AP", cur);
  const ar = agingTotal(input.ar) ?? arBs, ap = agingTotal(input.ap) ?? apBs;
  const cashChange = cash !== null && cashPrev !== null ? cash - cashPrev : null;
  const burn = cashChange !== null && cashChange < 0 ? -cashChange : null;

  const kpis: Kpi[] = [
    { section: "Growth", name: "Revenue (month)", value: rev, format: "money", compare: revPM, compareLabel: "Prior month" },
    { section: "Growth", name: "Revenue growth vs prior month", value: growth(rev, revPM), format: "percent" },
    { section: "Growth", name: "Revenue growth vs same month last year", value: growth(rev, revPY), format: "percent" },
    { section: "Growth", name: "Revenue (fiscal YTD)", value: revYtd, format: "money" },
    { section: "Profitability", name: "Gross profit (month)", value: gp, format: "money" },
    { section: "Profitability", name: "Gross margin (month)", value: ratio(gp, rev), format: "percent", compare: ratio(n(priorMonth, "GrossProfit"), revPM), compareLabel: "Prior month" },
    { section: "Profitability", name: "Gross margin (YTD)", value: ratio(gpYtd, revYtd), format: "percent" },
    { section: "Profitability", name: "Operating income (month)", value: opInc, format: "money" },
    { section: "Profitability", name: "Operating margin (month)", value: ratio(opInc, rev), format: "percent" },
  ];
  if (input.ebitda) {
    kpis.push({ section: "Profitability", name: "EBITDA (month)", value: input.ebitda.current, format: "money", note: "From your Management P&L mapping" });
    kpis.push({ section: "Profitability", name: "EBITDA margin (month)", value: ratio(input.ebitda.current, rev), format: "percent" });
    kpis.push({ section: "Profitability", name: "EBITDA (YTD)", value: input.ebitda.ytd, format: "money" });
  }
  kpis.push(
    { section: "Profitability", name: "Net income (month)", value: ni, format: "money", compare: n(priorMonth, "NetIncome"), compareLabel: "Prior month" },
    { section: "Profitability", name: "Net margin (month)", value: ratio(ni, rev), format: "percent" },
    { section: "Profitability", name: "Net income (YTD)", value: niYtd, format: "money" },
    { section: "Cash & liquidity", name: "Cash (bank balances)", value: cash, format: "money", compare: cashPrev, compareLabel: "Prior month-end" },
    { section: "Cash & liquidity", name: "Change in cash (month)", value: cashChange, format: "money" },
    { section: "Cash & liquidity", name: "Cash runway at this month's burn", value: burn && cash !== null ? cash / burn : null, format: "months", note: burn ? undefined : "Cash did not decrease this month" },
    { section: "Cash & liquidity", name: "Working capital", value: currentAssets !== null && currentLiabilities !== null ? currentAssets - currentLiabilities : null, format: "money" },
    { section: "Cash & liquidity", name: "Current ratio", value: ratio(currentAssets, currentLiabilities), format: "ratio" },
    { section: "Receivables & payables", name: "Accounts receivable", value: ar, format: "money" },
    { section: "Receivables & payables", name: "DSO (days sales outstanding)", value: ar !== null && rev ? (ar / rev) * days : null, format: "days", note: "AR ÷ month revenue × days in month" },
    { section: "Receivables & payables", name: "AR over 60 days past due", value: agingOver60(input.ar), format: "percent" },
    { section: "Receivables & payables", name: "Accounts payable", value: ap, format: "money" },
    { section: "Receivables & payables", name: "DPO (days payables outstanding)", value: ap !== null && cogs + opex ? (ap / (cogs + opex)) * days : null, format: "days", note: "AP ÷ month COGS and expenses × days in month" },
  );
  return kpis;
}
