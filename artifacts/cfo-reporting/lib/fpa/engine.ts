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
export type Totals = { revenue: number; cogs: number; grossProfit: number; opex: number; otherNet: number; netIncome: number };
export function totalsFor(accounts: { category: Category; values: (number | null)[] }[], i: number): Totals {
  const sum = (c: Category) => accounts.filter(a => a.category === c).reduce((s, a) => s + (a.values[i] ?? 0), 0);
  const revenue = sum("Income"), cogs = sum("COGS"), opex = sum("Expenses"), otherNet = sum("OtherIncome") - sum("OtherExpenses");
  return { revenue, cogs, grossProfit: revenue - cogs, opex, otherNet, netIncome: revenue - cogs - opex + otherNet };
}

// ---------- budget ----------
export type BudgetLine = { id: string; name: string; category: Category; amounts: number[] };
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
const isIncomeLike = (key: string) => ["Income", "OtherIncome", "revenue", "grossProfit", "netIncome", "otherNet"].includes(key);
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
  }
  const ni = (v: Record<Category, number>) => v.Income - v.COGS - v.Expenses + v.OtherIncome - v.OtherExpenses;
  out.push(row("netIncome", "Net income", "total", null, combine(ni, "actual"), combine(ni, "budget") as number[]));
  return out;
}

// ---------- forecast & scenarios ----------
export type Drivers = {
  revenueGrowthPct: number;          // monthly growth applied to the revenue run-rate
  grossMarginPct: number | null;     // null = keep the trailing-3-month margin
  opexGrowthPct: number;             // monthly growth applied to the operating expense run-rate
  hires: { month: string; monthlyCost: number; label: string }[];      // added to opex from that month on
  cashItems: { month: string; amount: number; label: string }[];       // one-off cash in (+) / out (−): equipment, loans, draws
  dsoDays: number | null;            // null = keep current
  dpoDays: number | null;
};
export type ScenarioKey = "base" | "upside" | "downside";
export const SCENARIOS: ScenarioKey[] = ["base", "upside", "downside"];
export function defaultDrivers(s: ScenarioKey): Drivers {
  return { revenueGrowthPct: s === "upside" ? 2 : s === "downside" ? -2 : 0, grossMarginPct: null,
    opexGrowthPct: s === "downside" ? 0.5 : 0, hires: [], cashItems: [], dsoDays: null, dpoDays: null };
}
export type ForecastMonth = Totals & { month: string; ar: number; ap: number; cash: number };
export type Forecast = { startMonth: string; base: { revenue: number; grossMarginPct: number; opex: number; otherNet: number; dsoDays: number; dpoDays: number };
  months: ForecastMonth[]; runwayMonths: number | null; endingCash: number; totals: Totals };

/**
 * Rolling 12-month forecast after the last closed month.
 * history: chronological monthly actual totals ending at the last closed month (at least 1 month).
 * Run-rates are the average of the last 3 history months; AR/AP follow revenue and costs at DSO/DPO days.
 */
export function forecast(history: { month: string; totals: Totals }[], balances: { cash: number; ar: number; ap: number }, d: Drivers): Forecast {
  if (!history.length) throw new Error("Forecast needs at least one month of actuals.");
  const last3 = history.slice(-3);
  const avg = (f: (t: Totals) => number) => last3.reduce((s, h) => s + f(h.totals), 0) / last3.length;
  const baseRevenue = avg(t => t.revenue), baseCogs = avg(t => t.cogs), baseOpex = avg(t => t.opex), baseOther = avg(t => t.otherNet);
  const trailingGm = baseRevenue ? (baseRevenue - baseCogs) / baseRevenue * 100 : 0;
  const gm = d.grossMarginPct ?? trailingGm;
  const lastRev = history[history.length - 1]!.totals.revenue, lastCosts = history[history.length - 1]!.totals.cogs + history[history.length - 1]!.totals.opex;
  const dso = d.dsoDays ?? (lastRev > 0 ? balances.ar / lastRev * 30 : 0);
  const dpo = d.dpoDays ?? (lastCosts > 0 ? balances.ap / lastCosts * 30 : 0);
  const startMonth = addMonths(history[history.length - 1]!.month, 1);
  let cash = balances.cash, ar = balances.ar, ap = balances.ap, runway: number | null = null;
  const months: ForecastMonth[] = [];
  for (let k = 0; k < 12; k++) {
    const month = addMonths(startMonth, k);
    const revenue = round2(baseRevenue * Math.pow(1 + d.revenueGrowthPct / 100, k + 1));
    const cogs = round2(revenue * (1 - gm / 100));
    const hires = d.hires.filter(h => h.month <= month).reduce((s, h) => s + h.monthlyCost, 0);
    const opex = round2(baseOpex * Math.pow(1 + d.opexGrowthPct / 100, k + 1) + hires);
    const otherNet = round2(baseOther);
    const netIncome = round2(revenue - cogs - opex + otherNet);
    const newAr = round2(revenue * dso / 30), newAp = round2((cogs + opex) * dpo / 30);
    const oneOff = d.cashItems.filter(c => c.month === month).reduce((s, c) => s + c.amount, 0);
    cash = round2(cash + netIncome - (newAr - ar) + (newAp - ap) + oneOff);
    ar = newAr; ap = newAp;
    if (runway === null && cash < 0) runway = k;
    months.push({ month, revenue, cogs, grossProfit: round2(revenue - cogs), opex, otherNet, netIncome, ar, ap, cash });
  }
  const sum = (f: (m: ForecastMonth) => number) => round2(months.reduce((s, m) => s + f(m), 0));
  return { startMonth, base: { revenue: round2(baseRevenue), grossMarginPct: round2(gm), opex: round2(baseOpex), otherNet: round2(baseOther), dsoDays: round2(dso), dpoDays: round2(dpo) },
    months, runwayMonths: runway, endingCash: cash,
    totals: { revenue: sum(m => m.revenue), cogs: sum(m => m.cogs), grossProfit: sum(m => m.grossProfit), opex: sum(m => m.opex), otherNet: sum(m => m.otherNet), netIncome: sum(m => m.netIncome) } };
}
