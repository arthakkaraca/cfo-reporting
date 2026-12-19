// FP&A outputs: computed model, Google Sheet tabs, and the client-dashboard payload. Pure.
import type { Cell, CellFormat, SheetRow, SheetTab } from "../report-packs/layout";
import { budgetVsActual, CATEGORIES, defaultDrivers, fiscalMonths, forecast, monthLabel, SCENARIOS, totalsFor,
  type BudgetLine, type BvaRow, type Drivers, type Forecast, type ScenarioKey } from "./engine";
import type { ActualsSnapshot } from "./store";

export const SCENARIO_LABEL: Record<ScenarioKey, string> = { base: "Base", upside: "Upside", downside: "Downside" };
export type Model = {
  fiscalYear: number; fyLabel: string; months: string[]; closedMonths: number; currency: string; basis: string;
  bva: BvaRow[]; forecasts: Partial<Record<ScenarioKey, Forecast>>; drivers: Record<ScenarioKey, Drivers>; forecastNote: string | null;
};

export function fyLabel(fiscalYear: number, fyStartMonth: number) {
  const m = fiscalMonths(fiscalYear, fyStartMonth);
  return fyStartMonth === 1 ? `FY${fiscalYear}` : `FY${fiscalYear}–${String(fiscalYear + 1).slice(2)} (${monthLabel(m[0]!)} – ${monthLabel(m[11]!)})`;
}

export function buildModel(fiscalYear: number, fyStartMonth: number, budget: BudgetLine[], scenarios: Partial<Record<ScenarioKey, Drivers>>, a: ActualsSnapshot): Model {
  const months = fiscalMonths(fiscalYear, fyStartMonth);
  const bva = budgetVsActual(budget, a.current, a.closedMonths);
  // Chronological closed history across both fiscal years, ending at the last closed month.
  const series = [...a.prior.months.map((m, i) => ({ m, i, src: a.prior })), ...a.current.months.map((m, i) => ({ m, i, src: a.current }))]
    .filter(x => a.lastClosedMonth !== null && x.m <= a.lastClosedMonth);
  const history = series.map(x => ({ month: x.m, totals: totalsFor(x.src.accounts, x.i) }));
  const drivers = Object.fromEntries(SCENARIOS.map(s => [s, scenarios[s] ?? defaultDrivers(s)])) as Record<ScenarioKey, Drivers>;
  const forecasts: Model["forecasts"] = {};
  let forecastNote: string | null = null;
  if (history.length && a.balances) for (const s of SCENARIOS) forecasts[s] = forecast(history, a.balances, drivers[s]);
  else forecastNote = "A forecast needs at least one closed month of QuickBooks actuals and a balance sheet. Refresh actuals after the first month closes.";
  return { fiscalYear, fyLabel: fyLabel(fiscalYear, fyStartMonth), months, closedMonths: a.closedMonths, currency: a.currency, basis: a.basis, bva, forecasts, drivers, forecastNote };
}

// ---------- Google Sheet tabs ----------
const t = (v: string): Cell => ({ v, f: "text" });
const n = (v: number | null, f: CellFormat = "money"): Cell => ({ v, f });
const head = (company: string, title: string, sub: string): SheetRow[] => [
  { style: "title", cells: [t(`${company}: ${title}`)] }, { style: "subtitle", cells: [t(sub)] }, { style: "blank", cells: [] }];

export function fpaTabs(company: string, m: Model): SheetTab[] {
  const sub = `${m.fyLabel} · ${m.basis} basis · ${m.currency} · actuals through ${m.closedMonths ? monthLabel(m.months[m.closedMonths - 1]!) : "no closed months yet"}`;
  const style = (r: BvaRow): SheetRow["style"] => (r.kind === "total" ? "total" : "normal");
  const label = (r: BvaRow) => (r.kind === "account" ? `    ${r.label}` : r.label);
  const tabs: SheetTab[] = [];
  tabs.push({ title: "Budget vs Actual YTD", freezeRows: 4, widths: [300, 130, 130, 130, 100, 140], rows: [
    ...head(company, "Budget vs Actual, year to date", sub),
    { style: "header", cells: [t(""), t("Actual YTD"), t("Budget YTD"), t("Variance"), t("Variance %"), t("Full-year budget")] },
    ...m.bva.map(r => ({ style: style(r), cells: [t(label(r)), n(r.ytd.actual), n(r.ytd.budget), n(r.ytd.variance), n(r.ytd.variancePct, "percent"), n(r.fullYearBudget)] })),
  ] });
  tabs.push({ title: "Variance by Month", freezeRows: 4, widths: [300, ...m.months.map(() => 110)], rows: [
    ...head(company, "Actual minus budget, by month", `${sub} · positive = above budget`),
    { style: "header", cells: [t(""), ...m.months.map(x => t(monthLabel(x)))] },
    ...m.bva.map(r => ({ style: style(r), cells: [t(label(r)), ...r.months.map(c => n(c.variance))] })),
  ] });
  tabs.push({ title: "Budget", freezeRows: 4, widths: [300, ...m.months.map(() => 100), 120], rows: [
    ...head(company, "Budget by month", sub),
    { style: "header", cells: [t(""), ...m.months.map(x => t(monthLabel(x))), t("Total")] },
    ...m.bva.map(r => ({ style: style(r), cells: [t(label(r)), ...r.months.map(c => n(c.budget)), n(r.fullYearBudget)] })),
  ] });
  const fcs = SCENARIOS.filter(s => m.forecasts[s]);
  if (fcs.length) {
    tabs.push({ title: "Scenarios", freezeRows: 4, widths: [300, ...fcs.map(() => 140)], rows: [
      ...head(company, "Scenario comparison, next 12 months", `Forecast ${monthLabel(m.forecasts[fcs[0]!]!.startMonth)} onward`),
      { style: "header", cells: [t(""), ...fcs.map(s => t(SCENARIO_LABEL[s]))] },
      ...([["Revenue", "revenue"], ["Gross profit", "grossProfit"], ["Operating expenses", "opex"], ["Net income", "netIncome"]] as const)
        .map(([l, k]) => ({ style: (k === "netIncome" ? "total" : "normal") as SheetRow["style"], cells: [t(l), ...fcs.map(s => n(m.forecasts[s]!.totals[k]))] })),
      { style: "normal", cells: [t("Ending cash"), ...fcs.map(s => n(m.forecasts[s]!.endingCash))] },
      { style: "normal", cells: [t("Cash runway"), ...fcs.map(s => t(m.forecasts[s]!.runwayMonths === null ? "12+ months" : `${m.forecasts[s]!.runwayMonths} months`))] },
      { style: "blank", cells: [] }, { style: "section", cells: [t("Assumptions")] },
      { style: "normal", cells: [t("Revenue growth per month"), ...fcs.map(s => n(m.drivers[s].revenueGrowthPct / 100, "percent"))] },
      { style: "normal", cells: [t("Gross margin"), ...fcs.map(s => n(m.forecasts[s]!.base.grossMarginPct / 100, "percent"))] },
      { style: "normal", cells: [t("Operating expense growth per month"), ...fcs.map(s => n(m.drivers[s].opexGrowthPct / 100, "percent"))] },
      { style: "normal", cells: [t("New hires (monthly cost at full run-rate)"), ...fcs.map(s => n(m.drivers[s].hires.reduce((a, h) => a + h.monthlyCost, 0)))] },
      { style: "normal", cells: [t("One-off cash items (net)"), ...fcs.map(s => n(m.drivers[s].cashItems.reduce((a, c) => a + c.amount, 0)))] },
      { style: "normal", cells: [t("Days sales outstanding"), ...fcs.map(s => n(m.forecasts[s]!.base.dsoDays, "days"))] },
      { style: "normal", cells: [t("Days payables outstanding"), ...fcs.map(s => n(m.forecasts[s]!.base.dpoDays, "days"))] },
    ] });
    for (const s of fcs) {
      const f = m.forecasts[s]!;
      const line = (l: string, k: keyof (typeof f.months)[number], style: SheetRow["style"] = "normal"): SheetRow =>
        ({ style, cells: [t(l), ...f.months.map(x => n(x[k] as number)), k === "cash" || k === "ar" || k === "ap" ? t("") : n(f.months.reduce((a, x) => a + (x[k] as number), 0))] });
      tabs.push({ title: `Forecast ${SCENARIO_LABEL[s]}`, freezeRows: 4, widths: [260, ...f.months.map(() => 105), 120], rows: [
        ...head(company, `${SCENARIO_LABEL[s]} forecast, next 12 months`, `Starts ${monthLabel(f.startMonth)} · built from the last 3 closed months`),
        { style: "header", cells: [t(""), ...f.months.map(x => t(monthLabel(x.month))), t("12-month total")] },
        line("Revenue", "revenue"), line("Cost of goods sold", "cogs"), line("Gross profit", "grossProfit", "total"),
        line("Operating expenses", "opex"), line("Other income (net)", "otherNet"), line("Net income", "netIncome", "total"),
        { style: "blank", cells: [] },
        line("Accounts receivable", "ar"), line("Accounts payable", "ap"), line("Cash balance", "cash", "total"),
      ] });
    }
  }
  return tabs;
}

// ---------- client dashboard payload ----------
export type FpaPayload = {
  version: 1; fyLabel: string; currency: string; closedMonths: number; months: string[];
  bva: { key: string; label: string; kind: BvaRow["kind"]; ytd: BvaRow["ytd"]; fullYearBudget: number; monthly: { actual: number | null; budget: number }[] }[];
  scenarios: { key: ScenarioKey; label: string; startMonth: string; months: { month: string; revenue: number; netIncome: number; cash: number }[];
    totals: { revenue: number; netIncome: number }; endingCash: number; runwayMonths: number | null }[];
};
/** What clients see: category totals and accounts for budget vs actual, plus scenario results (no internal assumptions detail). */
export function fpaPayload(m: Model): FpaPayload {
  return { version: 1, fyLabel: m.fyLabel, currency: m.currency, closedMonths: m.closedMonths, months: m.months,
    bva: m.bva.map(r => ({ key: r.key, label: r.label, kind: r.kind, ytd: r.ytd, fullYearBudget: r.fullYearBudget, monthly: r.months.map(c => ({ actual: c.actual, budget: c.budget })) })),
    scenarios: SCENARIOS.filter(s => m.forecasts[s]).map(s => { const f = m.forecasts[s]!; return { key: s, label: SCENARIO_LABEL[s], startMonth: f.startMonth,
      months: f.months.map(x => ({ month: x.month, revenue: x.revenue, netIncome: x.netIncome, cash: x.cash })),
      totals: { revenue: f.totals.revenue, netIncome: f.totals.netIncome }, endingCash: f.endingCash, runwayMonths: f.runwayMonths }; }) };
}
export { CATEGORIES };
