// Analytics engine: trends, ratios, drill-downs, health score, alerts, benchmarks. Pure: no I/O.
import { totalsFor, type AccountSeries, type Category, type Totals } from "../fpa/engine";

export type BsMonth = { month: string; cash: number | null; ar: number | null; inventory: number | null; currentAssets: number | null;
  currentLiabilities: number | null; ap: number | null; totalAssets: number | null; totalLiabilities: number | null; equity: number | null };
export type Party = { name: string; last12: number; prior12: number };
export type ArAging = { current: number; d1_30: number; d31_60: number; d61_90: number; d90plus: number; total: number };
/** Everything "Refresh" saves; pages compute from this without calling QuickBooks. */
export type AnalyticsSnapshot = {
  version: 1; refreshedAt: string; currency: string; basis: "Cash" | "Accrual"; fyStartMonth: number; lastClosedMonth: string;
  months: string[];                // 24 closed months, oldest first
  accounts: AccountSeries[];       // P&L by account, aligned with months
  bs: BsMonth[];                   // month-end balances, aligned with months
  customers: Party[] | null; products: Party[] | null; vendors: Party[] | null; arAging: ArAging | null;
};

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
const div = (a: number | null | undefined, b: number | null | undefined) => (a === null || a === undefined || b === null || b === undefined || b === 0 ? null : a / b);
const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);
const daysIn = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();

// ---------- monthly metrics ----------
export type MonthMetrics = Totals & {
  month: string; grossMarginPct: number | null; operatingMarginPct: number | null; netMarginPct: number | null; opexToRevenuePct: number | null;
  revenueYoYPct: number | null; ttmRevenue: number | null; ttmNetIncome: number | null;
  cash: number | null; cashChange: number | null; currentRatio: number | null; quickRatio: number | null;
  dsoDays: number | null; dpoDays: number | null; dioDays: number | null; cccDays: number | null; debtToEquity: number | null;
};

export function monthlyMetrics(s: AnalyticsSnapshot): MonthMetrics[] {
  const totals = s.months.map((_, i) => totalsFor(s.accounts, i));
  return s.months.map((month, i) => {
    const t = totals[i]!, b = s.bs[i];
    const has12 = i >= 11, window = has12 ? totals.slice(i - 11, i + 1) : null;
    const days12 = has12 ? sum(s.months.slice(i - 11, i + 1).map(daysIn)) : null;
    const ttm = window ? { revenue: sum(window.map(w => w.revenue)), cogs: sum(window.map(w => w.cogs)), opex: sum(window.map(w => w.opex)), netIncome: sum(window.map(w => w.netIncome)) } : null;
    // Days metrics use trailing-12-month flows when available, otherwise the latest 3 months annualized.
    const w3 = totals.slice(Math.max(0, i - 2), i + 1), d3 = sum(s.months.slice(Math.max(0, i - 2), i + 1).map(daysIn));
    const flow = ttm ? { rev: ttm.revenue, cogs: ttm.cogs, costs: ttm.cogs + ttm.opex, days: days12! }
      : { rev: sum(w3.map(w => w.revenue)), cogs: sum(w3.map(w => w.cogs)), costs: sum(w3.map(w => w.cogs + w.opex)), days: d3 };
    const perDay = (x: number) => (x > 0 ? x / flow.days : null);
    const dso = b?.ar !== null && b?.ar !== undefined && perDay(flow.rev) ? b.ar / perDay(flow.rev)! : null;
    const dpo = b?.ap !== null && b?.ap !== undefined && perDay(flow.costs) ? b.ap / perDay(flow.costs)! : null;
    const dio = b?.inventory && perDay(flow.cogs) ? b.inventory / perDay(flow.cogs)! : null;
    const prevCash = i > 0 ? s.bs[i - 1]?.cash ?? null : null;
    const yearAgo = i >= 12 ? totals[i - 12]!.revenue : null;
    return { month, ...t,
      grossMarginPct: div(t.grossProfit, t.revenue), operatingMarginPct: div(t.operatingIncome, t.revenue), netMarginPct: div(t.netIncome, t.revenue),
      opexToRevenuePct: div(t.opex, t.revenue), revenueYoYPct: yearAgo !== null && yearAgo !== 0 ? (t.revenue - yearAgo) / Math.abs(yearAgo) : null,
      ttmRevenue: ttm ? round(ttm.revenue) : null, ttmNetIncome: ttm ? round(ttm.netIncome) : null,
      cash: b?.cash ?? null, cashChange: b?.cash !== null && b?.cash !== undefined && prevCash !== null ? round(b.cash - prevCash) : null,
      currentRatio: div(b?.currentAssets, b?.currentLiabilities),
      quickRatio: b && b.currentLiabilities ? div((b.cash ?? 0) + (b.ar ?? 0), b.currentLiabilities) : null,
      dsoDays: dso === null ? null : round(dso, 1), dpoDays: dpo === null ? null : round(dpo, 1), dioDays: dio === null ? null : round(dio, 1),
      cccDays: dso === null || dpo === null ? null : round(dso + (dio ?? 0) - dpo, 1),
      debtToEquity: b && b.equity && b.equity > 0 ? div(b.totalLiabilities, b.equity) : null,
    };
  });
}

// ---------- TTM summary ----------
export type Ttm = { revenue: number; grossProfit: number; opex: number; operatingIncome: number; netIncome: number;
  grossMarginPct: number | null; operatingMarginPct: number | null; netMarginPct: number | null; opexToRevenuePct: number | null; months: number };
export function ttmTotals(s: AnalyticsSnapshot, endIndex = s.months.length - 1): Ttm | null {
  const from = endIndex - 11;
  if (from < 0) return null;
  const t = Array.from({ length: 12 }, (_, k) => totalsFor(s.accounts, from + k));
  const r = { revenue: sum(t.map(x => x.revenue)), grossProfit: sum(t.map(x => x.grossProfit)), opex: sum(t.map(x => x.opex)), operatingIncome: sum(t.map(x => x.operatingIncome)), netIncome: sum(t.map(x => x.netIncome)) };
  return { ...r, grossMarginPct: div(r.grossProfit, r.revenue), operatingMarginPct: div(r.operatingIncome, r.revenue), netMarginPct: div(r.netIncome, r.revenue), opexToRevenuePct: div(r.opex, r.revenue), months: 12 };
}

// ---------- drill-down ----------
export type DrillRow = { key: string; name: string; last12: number; prior12: number; change: number; changePct: number | null; share: number | null; series?: number[] };
export function accountDrill(s: AnalyticsSnapshot, categories: Category[]): DrillRow[] {
  const n = s.months.length, l12 = Math.max(0, n - 12), p12 = Math.max(0, n - 24);
  const rows = s.accounts.filter(a => categories.includes(a.category)).map(a => {
    const v = a.values.map(x => x ?? 0);
    const last12 = round(sum(v.slice(l12, n))), prior12 = round(sum(v.slice(p12, l12)));
    return { key: a.id, name: a.name, last12, prior12, change: round(last12 - prior12), changePct: prior12 ? (last12 - prior12) / Math.abs(prior12) : null, share: null as number | null, series: v };
  }).filter(r => r.last12 !== 0 || r.prior12 !== 0);
  const total = sum(rows.map(r => r.last12));
  return rows.map(r => ({ ...r, share: total ? r.last12 / total : null })).sort((a, b) => b.last12 - a.last12);
}
export function partyDrill(parties: Party[] | null): DrillRow[] | null {
  if (!parties) return null;
  const total = sum(parties.map(p => p.last12));
  return parties.filter(p => p.last12 || p.prior12).map(p => ({ key: p.name, name: p.name, last12: round(p.last12), prior12: round(p.prior12), change: round(p.last12 - p.prior12),
    changePct: p.prior12 ? (p.last12 - p.prior12) / Math.abs(p.prior12) : null, share: total ? p.last12 / total : null })).sort((a, b) => b.last12 - a.last12);
}
/** Expense accounts whose latest month is well above their own prior 6-month average. */
export function expenseSpikes(s: AnalyticsSnapshot): { name: string; latest: number; average: number; increase: number }[] {
  const n = s.months.length;
  if (n < 7) return [];
  const rev = sum(Array.from({ length: Math.min(3, n) }, (_, k) => totalsFor(s.accounts, n - 1 - k).revenue)) / Math.min(3, n);
  const floor = Math.max(1000, rev * 0.02);
  return s.accounts.filter(a => a.category === "Expenses" || a.category === "COGS").map(a => {
    const latest = a.values[n - 1] ?? 0, average = sum(a.values.slice(n - 7, n - 1).map(v => v ?? 0)) / 6;
    return { name: a.name, latest: round(latest), average: round(average), increase: round(latest - average) };
  }).filter(x => x.latest > x.average * 1.5 && x.increase >= floor).sort((a, b) => b.increase - a.increase);
}

// ---------- benchmarks ----------
export const BENCHMARK_METRICS = {
  grossMarginPct: { label: "Gross margin", unit: "percent", higherIsBetter: true },
  operatingMarginPct: { label: "Operating margin", unit: "percent", higherIsBetter: true },
  netMarginPct: { label: "Net margin", unit: "percent", higherIsBetter: true },
  opexToRevenuePct: { label: "Operating expenses / revenue", unit: "percent", higherIsBetter: false },
  revenueGrowthPct: { label: "Revenue growth (TTM, year over year)", unit: "percent", higherIsBetter: true },
  currentRatio: { label: "Current ratio", unit: "ratio", higherIsBetter: true },
  quickRatio: { label: "Quick ratio", unit: "ratio", higherIsBetter: true },
  dsoDays: { label: "Days sales outstanding", unit: "days", higherIsBetter: false },
  dpoDays: { label: "Days payables outstanding", unit: "days", higherIsBetter: true },
  dioDays: { label: "Days inventory outstanding", unit: "days", higherIsBetter: false },
  debtToEquity: { label: "Debt to equity", unit: "ratio", higherIsBetter: false },
} as const;
export type BenchmarkKey = keyof typeof BENCHMARK_METRICS;
/** Peer figures entered by the firm from its licensed source (e.g. RMA). Percent metrics are fractions (0.35 = 35%). */
export type BenchmarkSet = { id: string; name: string; source: string; metrics: Partial<Record<BenchmarkKey, { lower: number | null; median: number; upper: number | null }>> };
export type BenchmarkRow = { key: BenchmarkKey; label: string; unit: string; client: number | null; lower: number | null; median: number; upper: number | null;
  position: "better" | "typical" | "worse" | null };

export function currentRatios(s: AnalyticsSnapshot): Record<BenchmarkKey, number | null> {
  const m = monthlyMetrics(s), last = m[m.length - 1], t = ttmTotals(s), prior = ttmTotals(s, s.months.length - 13);
  return { grossMarginPct: t?.grossMarginPct ?? last?.grossMarginPct ?? null, operatingMarginPct: t?.operatingMarginPct ?? last?.operatingMarginPct ?? null,
    netMarginPct: t?.netMarginPct ?? last?.netMarginPct ?? null, opexToRevenuePct: t?.opexToRevenuePct ?? last?.opexToRevenuePct ?? null,
    revenueGrowthPct: t && prior && prior.revenue ? (t.revenue - prior.revenue) / Math.abs(prior.revenue) : null,
    currentRatio: last?.currentRatio ?? null, quickRatio: last?.quickRatio ?? null, dsoDays: last?.dsoDays ?? null, dpoDays: last?.dpoDays ?? null,
    dioDays: last?.dioDays ?? null, debtToEquity: last?.debtToEquity ?? null };
}
export function compareBenchmarks(s: AnalyticsSnapshot, set: BenchmarkSet | null): BenchmarkRow[] {
  if (!set) return [];
  const c = currentRatios(s);
  return (Object.keys(BENCHMARK_METRICS) as BenchmarkKey[]).filter(k => set.metrics[k]).map(k => {
    const b = set.metrics[k]!, meta = BENCHMARK_METRICS[k], v = c[k];
    let position: BenchmarkRow["position"] = null;
    if (v !== null) {
      const lo = b.lower ?? b.median, hi = b.upper ?? b.median;
      const good = meta.higherIsBetter ? v > hi : v < lo, bad = meta.higherIsBetter ? v < lo : v > hi;
      position = good ? "better" : bad ? "worse" : "typical";
    }
    return { key: k, label: meta.label, unit: meta.unit, client: v, lower: b.lower, median: b.median, upper: b.upper, position };
  });
}

// ---------- health score & alerts ----------
export type Alert = { severity: "high" | "medium" | "info"; title: string; detail: string };
export type HealthComponent = { key: string; label: string; weight: number; score: number | null; value: string; explain: string };
export type Health = { score: number | null; grade: "Strong" | "Stable" | "Watch" | "At risk" | null; components: HealthComponent[]; alerts: Alert[] };
const monthName = (m: string) => `${["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const lin = (v: number, bad: number, good: number) => Math.max(0, Math.min(1, (v - bad) / (good - bad)));
const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

export function health(s: AnalyticsSnapshot, benchmarks: BenchmarkRow[] = []): Health {
  const m = monthlyMetrics(s), n = m.length, last = m[n - 1]!, ttm = ttmTotals(s), prior = ttmTotals(s, n - 13);
  const growth = ttm && prior && prior.revenue ? (ttm.revenue - prior.revenue) / Math.abs(prior.revenue) : null;
  const recent = m.slice(-3), avgCashChange = recent.every(x => x.cashChange !== null) ? sum(recent.map(x => x.cashChange!)) / recent.length : null;
  const burning = avgCashChange !== null && avgCashChange < 0, runway = burning && last.cash !== null ? last.cash / -avgCashChange! : null;
  const netMargin = ttm?.netMarginPct ?? last.netMarginPct;
  const comps: HealthComponent[] = [
    { key: "profit", label: "Profitability", weight: 25, score: netMargin === null ? null : lin(netMargin, 0, 0.10),
      value: netMargin === null ? "–" : pct(netMargin), explain: "Net margin, trailing 12 months: full marks at 10% or more, none at break-even or a loss." },
    { key: "growth", label: "Growth", weight: 20, score: growth === null ? null : lin(growth, -0.10, 0.10),
      value: growth === null ? "needs 24 months" : pct(growth), explain: "Revenue, trailing 12 months vs the 12 before: full marks at +10%, none at −10%." },
    { key: "liquidity", label: "Liquidity", weight: 20, score: last.currentRatio === null ? null : lin(last.currentRatio, 1, 2),
      value: last.currentRatio === null ? "–" : `${last.currentRatio.toFixed(2)}x`, explain: "Current ratio at the last month-end: full marks at 2.0x, none at 1.0x or below." },
    { key: "cash", label: "Cash runway", weight: 20, score: avgCashChange === null ? null : !burning ? 1 : runway === null ? null : lin(runway, 3, 12),
      value: avgCashChange === null ? "–" : !burning ? "Cash not declining" : `${runway!.toFixed(1)} months`, explain: "If cash fell on average over the last 3 months: full marks at 12+ months of runway, none under 3." },
    { key: "collections", label: "Collections", weight: 15, score: last.dsoDays === null ? null : 1 - lin(last.dsoDays, 30, 90),
      value: last.dsoDays === null ? "–" : `${last.dsoDays.toFixed(0)} days`, explain: "Days sales outstanding: full marks at 30 days or less, none at 90+." },
  ];
  const scored = comps.filter(c => c.score !== null);
  const score = scored.length ? Math.round(sum(scored.map(c => c.score! * c.weight)) / sum(scored.map(c => c.weight)) * 100) : null;
  const grade = score === null ? null : score >= 80 ? "Strong" : score >= 60 ? "Stable" : score >= 40 ? "Watch" : "At risk";

  const alerts: Alert[] = [];
  if (n >= 3 && recent.every(x => x.netIncome < 0)) alerts.push({ severity: "high", title: "Losses three months running", detail: `Net income was negative in each of the last 3 months (${recent.map(x => Math.round(x.netIncome).toLocaleString("en-US")).join(", ")}).` });
  if (runway !== null && runway < 6) alerts.push({ severity: "high", title: `About ${runway.toFixed(1)} months of cash`, detail: "Cash fell over the last 3 months; at that pace the bank balance runs out soon." });
  else if (runway !== null && runway < 12) alerts.push({ severity: "medium", title: `About ${runway.toFixed(1)} months of cash`, detail: "Cash fell over the last 3 months; worth a cash plan." });
  if (growth !== null && growth < -0.10) alerts.push({ severity: "high", title: `Revenue down ${pct(-growth)} year over year`, detail: "Trailing 12 months compared with the 12 months before." });
  if (n >= 15) {
    const r3 = sum(recent.map(x => x.revenue)), py3 = sum(m.slice(n - 15, n - 12).map(x => x.revenue));
    if (py3 > 0 && (r3 - py3) / py3 < -0.10) alerts.push({ severity: "medium", title: `Last 3 months revenue down ${pct(-(r3 - py3) / py3)} vs a year ago`, detail: "Same three months last year for comparison." });
  }
  if (n >= 15) {
    const gm3 = div(sum(recent.map(x => x.grossProfit)), sum(recent.map(x => x.revenue))), gm12 = div(sum(m.slice(n - 15, n - 3).map(x => x.grossProfit)), sum(m.slice(n - 15, n - 3).map(x => x.revenue)));
    if (gm3 !== null && gm12 !== null && gm12 - gm3 > 0.03) alerts.push({ severity: "medium", title: `Gross margin slipping (${pct(gm3)} vs ${pct(gm12)})`, detail: "Last 3 months compared with the 12 months before them." });
  }
  if (last.currentRatio !== null && last.currentRatio < 1) alerts.push({ severity: "high", title: `Current ratio ${last.currentRatio.toFixed(2)}x`, detail: "Short-term liabilities exceed short-term assets." });
  else if (last.currentRatio !== null && last.currentRatio < 1.2) alerts.push({ severity: "medium", title: `Current ratio ${last.currentRatio.toFixed(2)}x`, detail: "Thin cushion between short-term assets and liabilities." });
  const yearAgo = n >= 13 ? m[n - 13]! : null;
  if (yearAgo?.dsoDays != null && last.dsoDays !== null && last.dsoDays - yearAgo.dsoDays > 10) alerts.push({ severity: "medium", title: `Customers paying slower: ${last.dsoDays.toFixed(0)} days (was ${yearAgo.dsoDays.toFixed(0)})`, detail: "Days sales outstanding compared with the same month last year." });
  if (s.arAging && s.arAging.total > 0) {
    const over60 = (s.arAging.d61_90 + s.arAging.d90plus) / s.arAging.total;
    if (over60 > 0.2) alerts.push({ severity: "medium", title: `${pct(over60)} of receivables over 60 days past due`, detail: `${Math.round(s.arAging.d61_90 + s.arAging.d90plus).toLocaleString("en-US")} of ${Math.round(s.arAging.total).toLocaleString("en-US")}.` });
  }
  const cust = partyDrill(s.customers);
  if (cust && cust[0]?.share && cust[0].share > 0.3) alerts.push({ severity: "medium", title: `Customer concentration: ${cust[0].name} is ${pct(cust[0].share)} of revenue`, detail: "Trailing 12 months. Losing this customer would hit revenue hard." });
  for (const sp of expenseSpikes(s).slice(0, 3)) alerts.push({ severity: "info", title: `${sp.name} jumped in ${monthName(s.months[n - 1]!)}`, detail: `${Math.round(sp.latest).toLocaleString("en-US")} vs a 6-month average of ${Math.round(sp.average).toLocaleString("en-US")}.` });
  for (const b of benchmarks.filter(x => x.position === "worse").slice(0, 3)) alerts.push({ severity: "info", title: `${b.label} below peers`, detail: "Outside the typical range of the selected benchmark set." });
  const order = { high: 0, medium: 1, info: 2 };
  alerts.sort((a, b) => order[a.severity] - order[b.severity]);
  return { score, grade, components: comps, alerts };
}
