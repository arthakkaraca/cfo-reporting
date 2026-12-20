// FP&A outputs: computed model, Google Sheet tabs, and the client-dashboard payload. Pure.
import type { Cell, CellFormat, SheetRow, SheetTab } from "../report-packs/layout";
import { budgetVsActual, CATEGORIES, CATEGORY_LABEL, defaultDrivers, fiscalMonths, forecast, monthLabel, SCENARIOS,
  type AccountSeries, type BudgetLine, type BvaRow, type CashFlow, type Drivers, type Forecast, type ScenarioKey } from "./engine";
import type { ActualsSnapshot } from "./store";

export const runwayText = (f: Forecast) => (f.runwayMonths === null ? `beyond ${monthLabel(f.endMonth)}` : `${f.runwayMonths} months`);
export const SCENARIO_LABEL: Record<ScenarioKey, string> = { base: "Base", upside: "Upside", downside: "Downside" };
export type Model = {
  fiscalYear: number; fyLabel: string; months: string[]; closedMonths: number; currency: string; basis: string;
  bva: BvaRow[]; forecasts: Partial<Record<ScenarioKey, Forecast>>; drivers: Record<ScenarioKey, Drivers>; forecastNote: string | null;
  /** Last closed months by account, for ratio suggestions and seasonal spreads in the budget editor. */
  history: { months: string[]; accounts: { id: string; category: AccountSeries["category"]; values: (number | null)[] }[] };
};

export function fyLabel(fiscalYear: number, fyStartMonth: number) {
  const m = fiscalMonths(fiscalYear, fyStartMonth);
  return fyStartMonth === 1 ? `FY${fiscalYear}` : `FY${fiscalYear}–${String(fiscalYear + 1).slice(2)} (${monthLabel(m[0]!)} – ${monthLabel(m[11]!)})`;
}

/** Closed months across both fiscal years, oldest first, with each account's actuals aligned to them. */
export function closedHistory(a: ActualsSnapshot): { months: string[]; accounts: AccountSeries[] } {
  const slots = [...a.prior.months.map((m, i) => ({ m, i, src: a.prior })), ...a.current.months.map((m, i) => ({ m, i, src: a.current }))]
    .filter(x => a.lastClosedMonth !== null && x.m <= a.lastClosedMonth);
  const ids = new Map<string, { id: string; name: string; category: (typeof CATEGORIES)[number] }>();
  for (const src of [a.prior, a.current]) for (const acc of src.accounts) ids.set(acc.id, { id: acc.id, name: acc.name, category: acc.category });
  return { months: slots.map(x => x.m), accounts: [...ids.values()].map(meta => ({ ...meta, values: slots.map(x => x.src.accounts.find(acc => acc.id === meta.id)?.values[x.i] ?? null) })) };
}
export function buildModel(fiscalYear: number, fyStartMonth: number, budget: BudgetLine[], scenarios: Partial<Record<ScenarioKey, Drivers>>, a: ActualsSnapshot,
  range?: { from: string; to: string } | null): Model {
  const months = fiscalMonths(fiscalYear, fyStartMonth);
  const bva = budgetVsActual(budget, a.current, a.closedMonths);
  const { months: historyMonths, accounts: historyAccounts } = closedHistory(a);
  const drivers = Object.fromEntries(SCENARIOS.map(s => [s, scenarios[s] ?? defaultDrivers(s)])) as Record<ScenarioKey, Drivers>;
  // Budget dependency rules drive the forecast too, unless a scenario sets its own rule for that account.
  const withBudgetRules = (d: Drivers): Drivers => {
    const ov = { ...(d.accountOverrides ?? {}) };
    for (const b of budget) if (b.driver && !ov[b.id]) ov[b.id] = { mode: "ratio", base: b.driver.base, pct: b.driver.pct, lagMonths: b.driver.lagMonths, fromBudget: true };
    return { ...d, accountOverrides: ov };
  };
  const forecasts: Model["forecasts"] = {};
  let forecastNote: string | null = null;
  if (historyMonths.length && a.balances) for (const s of SCENARIOS) forecasts[s] = forecast(historyMonths, historyAccounts, a.balances, withBudgetRules(drivers[s]), range);
  else forecastNote = "A forecast needs at least one closed month of QuickBooks actuals and a balance sheet. Refresh actuals after the first month closes.";
  return { fiscalYear, fyLabel: fyLabel(fiscalYear, fyStartMonth), months, closedMonths: a.closedMonths, currency: a.currency, basis: a.basis, bva, forecasts, drivers, forecastNote,
    history: { months: historyMonths, accounts: historyAccounts.map(x => ({ id: x.id, category: x.category, values: x.values })) } };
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
      ...head(company, "Scenario comparison", `Forecast ${monthLabel(m.forecasts[fcs[0]!]!.startMonth)} – ${monthLabel(m.forecasts[fcs[0]!]!.endMonth)}`),
      { style: "header", cells: [t(""), ...fcs.map(s => t(SCENARIO_LABEL[s]))] },
      ...([["Revenue", "revenue"], ["Gross profit", "grossProfit"], ["Operating expenses", "opex"], ["Net operating income", "operatingIncome"], ["Net income", "netIncome"]] as const)
        .map(([l, k]) => ({ style: (k === "netIncome" || k === "operatingIncome" ? "total" : "normal") as SheetRow["style"], cells: [t(l), ...fcs.map(s => n(m.forecasts[s]!.totals[k]))] })),
      { style: "normal", cells: [t("Ending cash"), ...fcs.map(s => n(m.forecasts[s]!.endingCash))] },
      { style: "normal", cells: [t(`Cash runway from ${monthLabel(m.forecasts[fcs[0]!]!.firstOpenMonth)}`), ...fcs.map(s => t(runwayText(m.forecasts[s]!)))] },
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
      const total = (vals: number[]) => n(Math.round(vals.reduce((x, y) => x + y, 0) * 100) / 100);
      const rows: SheetRow[] = [...head(company, `${SCENARIO_LABEL[s]} forecast by account`, `${monthLabel(f.startMonth)} – ${monthLabel(f.endMonth)} · each account from its own last-3-month run-rate`),
        { style: "header", cells: [t(""), ...f.months.map(x => t(monthLabel(x.month))), t("Period total"), t("Basis")] }];
      const sumRow = (label: string, key: "revenue" | "cogs" | "grossProfit" | "opex" | "operatingIncome" | "otherNet" | "netIncome"): SheetRow =>
        ({ style: "total", cells: [t(label), ...f.months.map(x => n(x[key])), total(f.months.map(x => x[key])), t("")] });
      for (const c of CATEGORIES) {
        const ls = f.lines.filter(l => l.category === c);
        if (!ls.length) continue;
        rows.push({ style: "section", cells: [t(CATEGORY_LABEL[c])] });
        for (const l of ls) rows.push({ style: "normal", cells: [t(`    ${l.name}`), ...l.values.map(v => n(v)), total(l.values), t(l.rule)] });
        if (c === "Income") rows.push(sumRow("Total revenue", "revenue"));
        if (c === "COGS") { rows.push(sumRow("Total cost of goods sold", "cogs")); rows.push(sumRow("Gross profit", "grossProfit")); }
        if (c === "Expenses") rows.push(sumRow("Total operating expenses", "opex"), sumRow("Net operating income", "operatingIncome"));
      }
      const cf = (label: string, key: keyof CashFlow, style: SheetRow["style"] = "normal", periodTotal = true): SheetRow =>
        ({ style, cells: [t(label), ...f.months.map(x => n(x.cashFlow[key])), periodTotal ? total(f.months.map(x => x.cashFlow[key])) : t("")] });
      rows.push(sumRow("Net income", "netIncome"), { style: "blank", cells: [] },
        { style: "section", cells: [t("Projected cash flow")] },
        cf("Opening cash", "opening", "normal", false), cf("    Net income", "netIncome"),
        cf("    (Increase) / decrease in receivables", "changeAr"), cf("    Increase / (decrease) in payables", "changeAp"),
        cf("Cash from operations", "operating", "total"), cf("Investing (equipment, other assets)", "investing"),
        cf("Financing (loans, repayments, owner draws and contributions)", "financing"), cf("Other one-off items", "other"),
        cf("Net change in cash", "netChange", "total"), cf("Closing cash", "closing", "total", false),
        { style: "blank", cells: [] },
        { style: "normal", cells: [t("Accounts receivable (month-end)"), ...f.months.map(x => n(x.ar))] },
        { style: "normal", cells: [t("Accounts payable (month-end)"), ...f.months.map(x => n(x.ap))] });
      tabs.push({ title: `Forecast ${SCENARIO_LABEL[s]}`, freezeRows: 4, widths: [280, ...f.months.map(() => 100), 120, 220], rows });
    }
  }
  return tabs;
}

// ---------- client dashboard payload ----------
type PayloadMonth = { month: string; revenue: number; cogs: number; grossProfit: number; opex: number; operatingIncome: number; otherNet: number; netIncome: number;
  cash: number; ar: number; ap: number; operating: number; investing: number; financing: number; other: number;
  opening: number; changeAr: number; changeAp: number; netChange: number };
export type FpaPayload = {
  version: 1; fyLabel: string; fyStartMonth?: number; currency: string; closedMonths: number; months: string[];
  bva: { key: string; label: string; kind: BvaRow["kind"]; category?: string | null; ytd: BvaRow["ytd"]; fullYearBudget: number; monthly: { actual: number | null; budget: number }[] }[];
  scenarios: { key: ScenarioKey; label: string; startMonth: string; endMonth: string; months: PayloadMonth[];
    lines?: { name: string; category: string; values: number[] }[];
    totals: { revenue: number; operatingIncome: number; netIncome: number }; endingCash: number; runwayMonths: number | null }[];
};
/** What clients see: budget vs actual and scenario results down to account level, without the firm's rules and assumptions. */
export function fpaPayload(m: Model, fyStartMonth?: number): FpaPayload {
  return { version: 1, fyLabel: m.fyLabel, fyStartMonth, currency: m.currency, closedMonths: m.closedMonths, months: m.months,
    bva: m.bva.map(r => ({ key: r.key, label: r.label, kind: r.kind, category: r.category, ytd: r.ytd, fullYearBudget: r.fullYearBudget, monthly: r.months.map(c => ({ actual: c.actual, budget: c.budget })) })),
    scenarios: SCENARIOS.filter(s => m.forecasts[s]).map(s => { const f = m.forecasts[s]!; return { key: s, label: SCENARIO_LABEL[s], startMonth: f.startMonth, endMonth: f.endMonth,
      months: f.months.map(x => ({ month: x.month, revenue: x.revenue, cogs: x.cogs, grossProfit: x.grossProfit, opex: x.opex, operatingIncome: x.operatingIncome,
        otherNet: x.otherNet, netIncome: x.netIncome, cash: x.cash, ar: x.ar, ap: x.ap, operating: x.cashFlow.operating, investing: x.cashFlow.investing,
        financing: x.cashFlow.financing, other: x.cashFlow.other, opening: x.cashFlow.opening, changeAr: x.cashFlow.changeAr, changeAp: x.cashFlow.changeAp, netChange: x.cashFlow.netChange })),
      lines: f.lines.map(l => ({ name: l.name, category: l.category, values: l.values })),
      totals: { revenue: f.totals.revenue, operatingIncome: f.totals.operatingIncome, netIncome: f.totals.netIncome }, endingCash: f.endingCash, runwayMonths: f.runwayMonths }; }) };
}
export { CATEGORIES };
