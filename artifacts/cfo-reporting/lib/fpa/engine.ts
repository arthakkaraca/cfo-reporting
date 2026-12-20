import type { AccountDriver, BaseRef, DetailLine, Spread } from "./drivers";
// FP&A calculation engine. Pure: no I/O, no server-only imports, fully unit-tested.
// Money is plain numbers rounded to cents at the edges; FP&A is planning, not ledger arithmetic.

export type Category = "Income" | "COGS" | "Expenses" | "OtherIncome" | "OtherExpenses";
export const CATEGORIES: Category[] = ["Income", "COGS", "Expenses", "OtherIncome", "OtherExpenses"];
export const CATEGORY_LABEL: Record<Category, string> = { Income: "Revenue", COGS: "Cost of goods sold", Expenses: "Operating expenses", OtherIncome: "Other income", OtherExpenses: "Other expenses" };
export type AccountSeries = { id: string; name: string; category: Category; values: (number | null)[] };
export type MonthlyByAccount = { months: string[]; accounts: AccountSeries[] };

const record = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const round2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown): number | null => {
  if (typeof v !== "string" || v.trim() === "") return null;
  const n = Number(v.replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
};

// ---------- months ----------
export function addMonths(month: string, k: number): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + k, 1)).toISOString().slice(0, 7);
}
export function monthEnd(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}
/** The 12 months of the fiscal year that starts in `fiscalYear` at `fyStartMonth` (1-12). */
export function fiscalMonths(fiscalYear: number, fyStartMonth: number): string[] {
  const first = `${fiscalYear}-${String(fyStartMonth).padStart(2, "0")}`;
  return Array.from({ length: 12 }, (_, i) => addMonths(first, i));
}
export const monthLabel = (m: string) => `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m.slice(5, 7)) - 1]} ${m.slice(2, 4)}`;

// ---------- QBO P&L-by-month → per-account monthly series ----------
/**
 * Parses a QuickBooks ProfitAndLoss report summarized by Month into one series per
 * account (by QBO account ID), for the requested `months` (YYYY-MM). A parent account's
 * own activity is its section total minus its sub-accounts, so nothing is double counted.
 * Columns are matched by their EndDate; the Total column is ignored.
 */
export function parsePnlByMonth(payload: unknown, months: string[]): MonthlyByAccount {
  if (!record(payload) || !record(payload.Header) || payload.Header.ReportName !== "ProfitAndLoss") throw new Error("Unexpected P&L report.");
  const cols = record(payload.Columns) && Array.isArray(payload.Columns.Column) ? payload.Columns.Column : [];
  const colIndex = months.map(m => cols.findIndex(c => record(c) && Array.isArray(c.MetaData) &&
    c.MetaData.some(x => record(x) && x.Name === "EndDate" && x.Value === monthEnd(m))));
  const accounts = new Map<string, AccountSeries>();
  const valuesOf = (colData: unknown): (number | null)[] => {
    const list = Array.isArray(colData) ? colData : [];
    return colIndex.map(i => (i > 0 && record(list[i]) ? num(list[i]!.value) : null));
  };
  const add = (id: string, name: string, category: Category, values: (number | null)[]) => {
    const prev = accounts.get(id);
    if (prev) { prev.values = prev.values.map((v, i) => (v === null && values[i] === null ? null : (v ?? 0) + (values[i] ?? 0))); return; }
    accounts.set(id, { id, name, category, values });
  };
  const visit = (rows: unknown, inherited: Category | null, depth: number): (number | null)[] => {
    const total: (number | null)[] = months.map(() => null);
    if (!Array.isArray(rows) || depth > 40) return total;
    const acc = (vals: (number | null)[]) => vals.forEach((v, i) => { if (v !== null) total[i] = (total[i] ?? 0) + v; });
    for (const row of rows) {
      if (!record(row)) continue;
      const category = typeof row.group === "string" && (CATEGORIES as string[]).includes(row.group) ? row.group as Category : inherited;
      if (row.type === "Data" || (!row.type && row.ColData)) {
        const cd = Array.isArray(row.ColData) ? row.ColData : [];
        const first = record(cd[0]) ? cd[0] : {};
        const vals = valuesOf(row.ColData);
        if (category && typeof first.value === "string") add(typeof first.id === "string" && first.id ? first.id : `name:${first.value}`, first.value, category, vals);
        acc(vals);
        continue;
      }
      const children = record(row.Rows) ? visit(row.Rows.Row, category, depth + 1) : months.map(() => null);
      const header = record(row.Header) && Array.isArray(row.Header.ColData) ? row.Header.ColData : null;
      const summary = record(row.Summary) ? valuesOf(row.Summary.ColData) : null;
      const headerFirst = header && record(header[0]) ? header[0] : null;
      if (headerFirst && typeof headerFirst.id === "string" && headerFirst.id && summary && category) {
        // Parent account: own activity = section total − sub-accounts.
        const own = summary.map((s, i) => (s === null ? null : round2(s - (children[i] ?? 0))));
        if (own.some(v => v !== null && Math.abs(v) >= 0.005)) add(headerFirst.id, String(headerFirst.value ?? ""), category, own);
      }
      acc(summary ?? children);
    }
    return total;
  };
  visit(record(payload.Rows) ? payload.Rows.Row : [], null, 0);
  return { months, accounts: [...accounts.values()] };
}

// ---------- totals ----------
export type Totals = { revenue: number; cogs: number; grossProfit: number; opex: number; operatingIncome: number; otherNet: number; netIncome: number };
export function totalsFor(accounts: { category: Category; values: (number | null)[] }[], i: number): Totals {
  const sum = (c: Category) => accounts.filter(a => a.category === c).reduce((s, a) => s + (a.values[i] ?? 0), 0);
  const revenue = sum("Income"), cogs = sum("COGS"), opex = sum("Expenses"), otherNet = sum("OtherIncome") - sum("OtherExpenses");
  return { revenue, cogs, grossProfit: revenue - cogs, opex, operatingIncome: revenue - cogs - opex, otherNet, netIncome: revenue - cogs - opex + otherNet };
}

// ---------- budget ----------
/** amounts are always the resolved monthly budget; driver / details (optional) say how they are calculated. */
export type BudgetLine = { id: string; name: string; category: Category; amounts: number[]; driver?: AccountDriver; details?: DetailLine[]; spread?: Spread };
/** Seeds a 12-month budget from last fiscal year's actuals, month by month, grown by category. */
export function seedBudget(prior: MonthlyByAccount, growth: { revenuePct: number; costPct: number }): BudgetLine[] {
  return prior.accounts
    .filter(a => a.values.some(v => v !== null && v !== 0))
    .map(a => {
      const g = 1 + (a.category === "Income" || a.category === "OtherIncome" ? growth.revenuePct : growth.costPct) / 100;
      return { id: a.id, name: a.name, category: a.category, amounts: Array.from({ length: 12 }, (_, i) => round2((a.values[i] ?? 0) * g)) };
    })
    .sort((x, y) => CATEGORIES.indexOf(x.category) - CATEGORIES.indexOf(y.category) || x.name.localeCompare(y.name));
}

// ---------- budget vs actual ----------
export type VarianceCell = { actual: number | null; budget: number; variance: number | null; variancePct: number | null; favorable: boolean | null };
export type BvaRow = { key: string; label: string; kind: "account" | "total"; category: Category | null; months: VarianceCell[]; ytd: VarianceCell; fullYearBudget: number };
const isIncomeLike = (key: string) => ["Income", "OtherIncome", "revenue", "grossProfit", "operatingIncome", "netIncome", "otherNet"].includes(key);
function cell(actual: number | null, budget: number, incomeLike: boolean): VarianceCell {
  if (actual === null) return { actual, budget, variance: null, variancePct: null, favorable: null };
  const variance = round2(actual - budget);
  return { actual: round2(actual), budget: round2(budget), variance, variancePct: budget ? variance / Math.abs(budget) : null,
    favorable: variance === 0 ? null : incomeLike ? variance > 0 : variance < 0 };
}
/**
 * Budget vs actual for one fiscal year. `actualMonths` is how many months of `actuals`
 * are closed (0-12); later months show budget only, and YTD covers closed months only.
 */
export function budgetVsActual(budget: BudgetLine[], actuals: MonthlyByAccount, actualMonths: number): BvaRow[] {
  const ids = new Set([...budget.map(b => b.id), ...actuals.accounts.map(a => a.id)]);
  const lines = [...ids].map(id => {
    const b = budget.find(x => x.id === id), a = actuals.accounts.find(x => x.id === id);
    return { id, name: b?.name ?? a!.name, category: (b?.category ?? a!.category) as Category,
      budget: b?.amounts ?? Array(12).fill(0) as number[], actual: Array.from({ length: 12 }, (_, i) => (i < actualMonths ? a?.values[i] ?? 0 : null)) };
  }).filter(l => l.budget.some(v => v !== 0) || l.actual.some(v => v !== null && v !== 0))
    .sort((x, y) => CATEGORIES.indexOf(x.category) - CATEGORIES.indexOf(y.category) || x.name.localeCompare(y.name));
  const row = (key: string, label: string, kind: BvaRow["kind"], category: Category | null, actual: (number | null)[], bud: number[]): BvaRow => {
    const inc = isIncomeLike(category ?? key);
    const ytdA = actualMonths ? actual.slice(0, actualMonths).reduce<number>((s, v) => s + (v ?? 0), 0) : null;
    const ytdB = bud.slice(0, actualMonths).reduce((s, v) => s + v, 0);
    return { key, label, kind, category, months: bud.map((bv, i) => cell(actual[i] ?? null, bv, inc)), ytd: cell(ytdA, ytdB, inc), fullYearBudget: round2(bud.reduce((s, v) => s + v, 0)) };
  };
  const out: BvaRow[] = [];
  const catSeries = (c: Category) => ({
    actual: Array.from({ length: 12 }, (_, i) => (i < actualMonths ? lines.filter(l => l.category === c).reduce((s, l) => s + (l.actual[i] ?? 0), 0) : null)),
    budget: Array.from({ length: 12 }, (_, i) => lines.filter(l => l.category === c).reduce((s, l) => s + l.budget[i]!, 0)),
  });
  const cats = Object.fromEntries(CATEGORIES.map(c => [c, catSeries(c)])) as Record<Category, { actual: (number | null)[]; budget: number[] }>;
  const combine = (f: (c: Record<Category, number>) => number, which: "actual" | "budget") => Array.from({ length: 12 }, (_, i) => {
    if (which === "actual" && i >= actualMonths) return null;
    return f(Object.fromEntries(CATEGORIES.map(c => [c, (cats[c][which][i] ?? 0) as number])) as Record<Category, number>);
  });
  for (const c of CATEGORIES) {
    const ls = lines.filter(l => l.category === c);
    if (!ls.length) continue;
    for (const l of ls) out.push(row(l.id, l.name, "account", c, l.actual, l.budget));
    out.push(row(c, `Total ${CATEGORY_LABEL[c].toLowerCase()}`, "total", c, cats[c].actual, cats[c].budget));
    if (c === "COGS") {
      const gp = (v: Record<Category, number>) => v.Income - v.COGS;
      out.push(row("grossProfit", "Gross profit", "total", null, combine(gp, "actual"), combine(gp, "budget") as number[]));
    }
    if (c === "Expenses") {
      const noi = (v: Record<Category, number>) => v.Income - v.COGS - v.Expenses;
      out.push(row("operatingIncome", "Net operating income", "total", null, combine(noi, "actual"), combine(noi, "budget") as number[]));
    }
  }
  const ni = (v: Record<Category, number>) => v.Income - v.COGS - v.Expenses + v.OtherIncome - v.OtherExpenses;
  out.push(row("netIncome", "Net income", "total", null, combine(ni, "actual"), combine(ni, "budget") as number[]));
  return out;
}

// ---------- forecast & scenarios ----------
export type CashItemKind = "investing" | "financing" | "other";
export type AccountOverride = { mode: "growth"; pct: number } | { mode: "fixed"; amount: number }
  | { mode: "ratio"; base: BaseRef; pct: number; lagMonths: number; fromBudget?: boolean }; // % of another account or a total
export type Drivers = {
  revenueGrowthPct: number;          // monthly growth applied to each revenue account's run-rate
  grossMarginPct: number | null;     // null = cost of goods follows revenue at its recent ratio
  opexGrowthPct: number;             // monthly growth applied to each operating expense account's run-rate
  hires: { month: string; monthlyCost: number; label: string }[];      // separate expense line from that month on
  cashItems: { month: string; amount: number; label: string; kind?: CashItemKind }[]; // one-off cash in (+) / out (−)
  dsoDays: number | null;            // null = keep current
  dpoDays: number | null;
  accountOverrides?: Record<string, AccountOverride>; // per account: its own monthly growth %, or a fixed monthly amount
  /** Revenue seasonality: none (flat run-rate), the last 12 closed months' pattern, or manual % of the year per calendar month (Jan..Dec). */
  seasonality?: { mode: "none" | "history" | "manual"; weights?: number[] };
};
/** Seasonal index per calendar month (index 0 = January), averaging 1. Null = no seasonality. */
export function seasonalIndex(mode: NonNullable<Drivers["seasonality"]>, historyMonths: string[], accounts: AccountSeries[]): number[] | null {
  if (mode.mode === "manual") {
    const w = mode.weights ?? [], tot = w.reduce((a, b) => a + Math.max(0, b), 0);
    return w.length === 12 && tot > 0 ? w.map(x => (Math.max(0, x) / tot) * 12) : null;
  }
  if (mode.mode !== "history" || historyMonths.length < 12) return null;
  const n = historyMonths.length, idx = Array(12).fill(0) as number[];
  for (let i = n - 12; i < n; i++) idx[Number(historyMonths[i]!.slice(5, 7)) - 1] = Math.max(0, totalsFor(accounts, i).revenue);
  const avg = idx.reduce((a, b) => a + b, 0) / 12;
  return avg > 0 ? idx.map(v => v / avg) : null;
}
export type ScenarioKey = "base" | "upside" | "downside";
export const SCENARIOS: ScenarioKey[] = ["base", "upside", "downside"];
export function defaultDrivers(s: ScenarioKey): Drivers {
  return { revenueGrowthPct: s === "upside" ? 2 : s === "downside" ? -2 : 0, grossMarginPct: null,
    opexGrowthPct: s === "downside" ? 0.5 : 0, hires: [], cashItems: [], dsoDays: null, dpoDays: null, accountOverrides: {} };
}
/** Projected cash flow for one month (indirect method). */
export type CashFlow = { opening: number; netIncome: number; changeAr: number; changeAp: number; operating: number;
  investing: number; financing: number; other: number; netChange: number; closing: number };
export type ForecastMonth = Totals & { month: string; ar: number; ap: number; cash: number; cashFlow: CashFlow };
export type ForecastLine = { id: string; name: string; category: Category; runRate: number; rule: string; values: number[] };
export type Forecast = { startMonth: string; endMonth: string; firstOpenMonth: string; base: { revenue: number; grossMarginPct: number; opex: number; otherNet: number; dsoDays: number; dpoDays: number };
  months: ForecastMonth[]; lines: ForecastLine[]; runwayMonths: number | null; endingCash: number; totals: Totals };

/**
 * Rolling 12-month forecast after the last closed month, built account by account.
 * history: closed months in order (at least 1) and each account's actuals aligned to them.
 * Each account starts from its own run-rate (average of the last 3 closed months), then:
 *   revenue accounts grow at revenueGrowthPct; cost-of-goods accounts follow revenue
 *   (or are scaled to hit grossMarginPct); expense accounts grow at opexGrowthPct;
 *   other income/expense stay flat. A per-account override (growth % or fixed amount) wins.
 * Hires are their own expense line. AR/AP follow revenue and costs at DSO/DPO days.
 */
export const MAX_FORECAST_MONTHS = 36;
/** Months from a to b inclusive (0 if b is before a). */
export const monthSpan = (a: string, b: string) => Math.max(0, (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5, 7)) - Number(a.slice(5, 7)) + 1);
/**
 * Default range: the 12 months after the last closed month. A chosen range is clamped so it never
 * starts before the first open month and never runs past MAX_FORECAST_MONTHS from it.
 */
export function forecastRange(lastClosed: string, chosen?: { from: string; to: string } | null) {
  const open = addMonths(lastClosed, 1), maxTo = addMonths(open, MAX_FORECAST_MONTHS - 1);
  let from = chosen?.from && chosen.from > open ? chosen.from : open;
  if (from > maxTo) from = maxTo;
  let to = chosen?.to ?? addMonths(from, 11);
  if (to < from) to = from;
  if (to > maxTo) to = maxTo;
  return { from, to };
}
export function forecast(historyMonths: string[], accounts: AccountSeries[], balances: { cash: number; ar: number; ap: number }, d: Drivers,
  range?: { from: string; to: string } | null): Forecast {
  if (!historyMonths.length) throw new Error("Forecast needs at least one month of actuals.");
  const n = historyMonths.length, from = Math.max(0, n - 3), span = n - from;
  const runRate = (a: AccountSeries) => a.values.slice(from, n).reduce<number>((s, v) => s + (v ?? 0), 0) / span;
  const lastTotals = totalsFor(accounts, n - 1);
  const histTotals = Array.from({ length: span }, (_, k) => totalsFor(accounts, from + k));
  const avg = (f: (t: Totals) => number) => histTotals.reduce((s, t) => s + f(t), 0) / span;
  const baseRevenue = avg(t => t.revenue), baseCogs = avg(t => t.cogs);
  const trailingGm = baseRevenue ? (baseRevenue - baseCogs) / baseRevenue * 100 : 0;
  const lastCosts = lastTotals.cogs + lastTotals.opex;
  const dso = d.dsoDays ?? (lastTotals.revenue > 0 ? balances.ar / lastTotals.revenue * 30 : 0);
  const dpo = d.dpoDays ?? (lastCosts > 0 ? balances.ap / lastCosts * 30 : 0);
  // Project every month from the first open month to the end of the range (so balances carry forward),
  // then report only the chosen range.
  const firstOpen = addMonths(historyMonths[n - 1]!, 1);
  const { from: startMonth, to: endMonth } = forecastRange(historyMonths[n - 1]!, range);
  const fMonths = Array.from({ length: monthSpan(firstOpen, endMonth) }, (_, k) => addMonths(firstOpen, k));
  const overrides = d.accountOverrides ?? {};
  const grow = (base: number, pct: number, k: number) => round2(base * Math.pow(1 + pct / 100, k + 1));
  const pctLabel = (p: number) => `${p > 0 ? "+" : ""}${p}%/mo`;

  // 1) Revenue and other non-COGS lines.
  const lines: ForecastLine[] = [];
  const active = accounts.filter(a => a.values.slice(from, n).some(v => v) || overrides[a.id]);
  const isRatio = (id: string) => overrides[id]?.mode === "ratio";
  const season = d.seasonality ? seasonalIndex(d.seasonality, historyMonths, accounts) : null;
  const idxOf = (m: string) => (season ? season[Number(m.slice(5, 7)) - 1]! : 1);
  // Revenue run-rate with the seasonal shape taken out (so growth applies to the underlying level).
  const deseason = (a: AccountSeries) => {
    if (!season) return runRate(a);
    let sum = 0, cnt = 0;
    for (let i = from; i < n; i++) { const ix = idxOf(historyMonths[i]!); if (ix > 0.05) { sum += (a.values[i] ?? 0) / ix; cnt++; } }
    return cnt ? sum / cnt : runRate(a);
  };
  for (const a of active.filter(x => x.category !== "COGS" && !isRatio(x.id))) {
    const rr = round2(runRate(a)), o = overrides[a.id] as Exclude<AccountOverride, { mode: "ratio" }> | undefined;
    const pct = a.category === "Income" ? d.revenueGrowthPct : a.category === "Expenses" ? d.opexGrowthPct : 0;
    const seasonal = !!season && a.category === "Income" && o?.mode !== "fixed";
    const level = seasonal ? deseason(a) : rr;
    const values = fMonths.map((m, k) => (o?.mode === "fixed" ? round2(o.amount) : round2(grow(level, o?.mode === "growth" ? o.pct : pct, k) * (seasonal ? idxOf(m) : 1))));
    const rule = (o?.mode === "fixed" ? "Fixed amount" : o?.mode === "growth" ? `Own growth ${pctLabel(o.pct)}` :
      a.category === "Income" ? `Revenue growth ${pctLabel(pct)}` : a.category === "Expenses" ? `Expense growth ${pctLabel(pct)}` : "Flat at run-rate") + (seasonal ? ", seasonal" : "");
    lines.push({ id: a.id, name: a.name, category: a.category, runRate: rr, rule, values });
  }
  const revenueByMonth = fMonths.map((_, k) => lines.filter(l => l.category === "Income").reduce((s, l) => s + l.values[k]!, 0));
  // 2) Cost of goods: follows revenue at its recent ratio, or scaled to the target gross margin.
  const cogsAccounts = active.filter(x => x.category === "COGS" && !isRatio(x.id));
  const flexible = cogsAccounts.filter(a => !overrides[a.id]);
  const flexBase = flexible.reduce((s, a) => s + runRate(a), 0);
  for (const a of cogsAccounts) {
    const rr = round2(runRate(a)), o = overrides[a.id] as Exclude<AccountOverride, { mode: "ratio" }> | undefined;
    let values: number[], rule: string;
    if (o) { values = fMonths.map((_, k) => (o.mode === "fixed" ? round2(o.amount) : grow(rr, o.pct, k))); rule = o.mode === "fixed" ? "Fixed amount" : `Own growth ${pctLabel(o.pct)}`; }
    else if (d.grossMarginPct !== null) {
      const share = flexBase ? runRate(a) / flexBase : 1 / Math.max(1, flexible.length);
      values = fMonths.map((_, k) => {
        const fixedCogs = cogsAccounts.filter(x => overrides[x.id]).reduce((s, x) => { const ov = overrides[x.id]!; return s + (ov.mode === "fixed" ? ov.amount : ov.mode === "growth" ? runRate(x) * Math.pow(1 + ov.pct / 100, k + 1) : 0); }, 0);
        return round2(Math.max(0, revenueByMonth[k]! * (1 - d.grossMarginPct! / 100) - fixedCogs) * share);
      });
      rule = `Scaled to ${d.grossMarginPct}% gross margin`;
    } else {
      values = fMonths.map((_, k) => round2(baseRevenue ? rr * revenueByMonth[k]! / baseRevenue : rr));
      rule = "Follows revenue";
    }
    lines.push({ id: a.id, name: a.name, category: "COGS", runRate: rr, rule, values });
  }
  // 2b) Ratio rules: % of another account or of a total, optionally lagged (lagged months before the forecast use actuals).
  const ratioAccs = active.filter(x => isRatio(x.id));
  const names = new Map(accounts.map(a => [a.id, a.name]));
  const TOTALS: Record<string, { plus: Category[]; minus: Category[] }> = { revenue: { plus: ["Income"], minus: [] }, cogs: { plus: ["COGS"], minus: [] }, grossProfit: { plus: ["Income"], minus: ["COGS"] }, opex: { plus: ["Expenses"], minus: [] } };
  const TOTAL_NAMES: Record<string, string> = { revenue: "total revenue", cogs: "total cost of goods sold", grossProfit: "gross profit", opex: "total operating expenses" };
  const solved = new Map<string, number[] | null>(), visiting = new Set<string>();
  const histValue = (b: BaseRef, i: number) => {
    if (i < 0) return 0;
    if (b.kind === "account") return accounts.find(x => x.id === b.id)?.values[i] ?? 0;
    const t = totalsFor(accounts, i); return b.total === "revenue" ? t.revenue : b.total === "cogs" ? t.cogs : b.total === "grossProfit" ? t.grossProfit : t.opex;
  };
  const seriesFor = (id: string): number[] | null => lines.find(l => l.id === id)?.values ?? (ratioAccs.some(r => r.id === id) ? solveRatio(ratioAccs.find(r => r.id === id)!) : fMonths.map(() => 0));
  function solveRatio(a: AccountSeries): number[] | null {
    if (solved.has(a.id)) return solved.get(a.id)!;
    if (visiting.has(a.id)) return null;
    visiting.add(a.id);
    const o = overrides[a.id] as Extract<AccountOverride, { mode: "ratio" }>;
    let base: number[] | null;
    if (o.base.kind === "account") base = seriesFor(o.base.id);
    else {
      const t = TOTALS[o.base.total]!;
      if (t.plus.includes(a.category) || t.minus.includes(a.category)) base = null;
      else {
        base = fMonths.map(() => 0);
        const members = [...lines.filter(l => t.plus.includes(l.category) || t.minus.includes(l.category)).map(l => ({ cat: l.category, v: l.values as number[] | null })),
          ...ratioAccs.filter(r => r.id !== a.id && (t.plus.includes(r.category) || t.minus.includes(r.category))).map(r => ({ cat: r.category, v: solveRatio(r) }))];
        for (const m of members) { if (!m.v) { base = null; break; } const sign = t.plus.includes(m.cat) ? 1 : -1; m.v.forEach((x, k) => { base![k]! += sign * x; }); }
      }
    }
    visiting.delete(a.id);
    const v = base ? fMonths.map((_, k) => round2((k - o.lagMonths >= 0 ? base![k - o.lagMonths]! : histValue(o.base, n + k - o.lagMonths)) * o.pct / 100)) : null;
    solved.set(a.id, v);
    return v;
  }
  for (const a of ratioAccs) {
    const o = overrides[a.id] as Extract<AccountOverride, { mode: "ratio" }>, rr = round2(runRate(a));
    const v = solveRatio(a);
    const baseName = o.base.kind === "account" ? names.get(o.base.id) ?? "an account" : TOTAL_NAMES[o.base.total]!;
    lines.push({ id: a.id, name: a.name, category: a.category, runRate: rr,
      rule: v ? `${o.pct}% of ${baseName}${o.lagMonths ? `, ${o.lagMonths} mo later` : ""}${o.fromBudget ? " (budget rule)" : ""}` : "Circular rule: flat at run-rate",
      values: v ?? fMonths.map(() => rr) });
  }
  // 3) New hires as their own expense line.
  if (d.hires.length) lines.push({ id: "__hires", name: "New hires", category: "Expenses", runRate: 0, rule: d.hires.map(h => `${h.label || "Hire"} from ${monthLabel(h.month)}`).join("; "),
    values: fMonths.map(m => round2(d.hires.filter(h => h.month <= m).reduce((s, h) => s + h.monthlyCost, 0))) });
  lines.sort((x, y) => CATEGORIES.indexOf(x.category) - CATEGORIES.indexOf(y.category) || (x.id === "__hires" ? 1 : y.id === "__hires" ? -1 : x.name.localeCompare(y.name)));

  // 4) Totals, working capital and cash, month by month.
  let cash = balances.cash, ar = balances.ar, ap = balances.ap, runway: number | null = null;
  const allMonths: ForecastMonth[] = fMonths.map((month, k) => {
    const t = totalsFor(lines.map(l => ({ category: l.category, values: l.values })), k);
    const r = { revenue: round2(t.revenue), cogs: round2(t.cogs), grossProfit: round2(t.grossProfit), opex: round2(t.opex), operatingIncome: round2(t.operatingIncome), otherNet: round2(t.otherNet), netIncome: round2(t.netIncome) };
    const newAr = round2(r.revenue * dso / 30), newAp = round2((r.cogs + r.opex) * dpo / 30);
    const items = d.cashItems.filter(c => c.month === month);
    const byKind = (kind: CashItemKind) => round2(items.filter(c => (c.kind ?? "other") === kind).reduce((s, c) => s + c.amount, 0));
    const opening = cash, changeAr = round2(-(newAr - ar)), changeAp = round2(newAp - ap);
    const operating = round2(r.netIncome + changeAr + changeAp), investing = byKind("investing"), financing = byKind("financing"), other = byKind("other");
    const netChange = round2(operating + investing + financing + other);
    cash = round2(opening + netChange);
    ar = newAr; ap = newAp;
    if (runway === null && cash < 0) runway = k;
    return { month, ...r, ar, ap, cash, cashFlow: { opening, netIncome: r.netIncome, changeAr, changeAp, operating, investing, financing, other, netChange, closing: cash } };
  });
  const skip = monthSpan(firstOpen, startMonth) - 1;
  const months = allMonths.slice(skip);
  for (const l of lines) l.values = l.values.slice(skip);
  const sum = (f: (m: ForecastMonth) => number) => round2(months.reduce((s, m) => s + f(m), 0));
  const totalsAll = { revenue: sum(m => m.revenue), cogs: sum(m => m.cogs), grossProfit: sum(m => m.grossProfit), opex: sum(m => m.opex), operatingIncome: sum(m => m.operatingIncome), otherNet: sum(m => m.otherNet), netIncome: sum(m => m.netIncome) };
  return { startMonth, endMonth, firstOpenMonth: firstOpen, base: { revenue: round2(baseRevenue), grossMarginPct: round2(d.grossMarginPct ?? trailingGm), opex: round2(avg(t => t.opex)), otherNet: round2(avg(t => t.otherNet)), dsoDays: round2(dso), dpoDays: round2(dpo) },
    months, lines, runwayMonths: runway, endingCash: months[months.length - 1]!.cash, totals: totalsAll };
}
