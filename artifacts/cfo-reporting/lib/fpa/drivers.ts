// Driver-based budget lines: an account can be a % of another account or of a total (with an optional
// month lag), or the sum of detail lines (vendors, units x rate, payroll, free-form). Pure: no I/O.
// Used by the server (to resolve and save) and by the browser (to preview while editing).
import type { BudgetLine, Category, MonthlyByAccount } from "./engine";

export type TotalKey = "revenue" | "cogs" | "grossProfit" | "opex";
export type BaseRef = { kind: "account"; id: string } | { kind: "total"; total: TotalKey };
export type AccountDriver = { base: BaseRef; pct: number; lagMonths: number }; // pct: 42 = 42%
export type DetailLine =
  | { id: string; kind: "vendor" | "custom"; label: string; amounts: number[] }
  | { id: string; kind: "units"; label: string; units: number[]; rate: number }
  | { id: string; kind: "payroll"; label: string; headcount: number; annualSalary: number; startMonth: number; endMonth: number;
      raisePct: number; raiseMonth: number | null; burdenPct: number };
export type DetailKind = DetailLine["kind"];
/** An annual amount spread over the 12 fiscal months: like the last 12 months, by your own %s, or evenly. */
export type SpreadMethod = "history" | "manual" | "equal";
export type Spread = { annual: number; method: SpreadMethod; weights?: number[] }; // weights: 12 %s in fiscal-month order (manual)
export const SPREAD_LABEL: Record<SpreadMethod, string> = { history: "Seasonal, like the last 12 months", manual: "Manual monthly %", equal: "Evenly over 12 months" };

export const TOTAL_LABEL: Record<TotalKey, string> = { revenue: "Total revenue", cogs: "Total cost of goods sold", grossProfit: "Gross profit", opex: "Total operating expenses" };
export const DETAIL_LABEL: Record<DetailKind, string> = { vendor: "Vendor", custom: "Line", units: "Units x rate", payroll: "Payroll" };
const TOTAL_CATS: Record<TotalKey, { plus: Category[]; minus: Category[] }> = {
  revenue: { plus: ["Income"], minus: [] }, cogs: { plus: ["COGS"], minus: [] }, grossProfit: { plus: ["Income"], minus: ["COGS"] }, opex: { plus: ["Expenses"], minus: [] },
};
const r2 = (n: number) => Math.round(n * 100) / 100;

/** One detail line's 12 monthly amounts. */
export function detailAmounts(d: DetailLine): number[] {
  if (d.kind === "vendor" || d.kind === "custom") return d.amounts.map(r2);
  if (d.kind === "units") { const rate = d.rate; return d.units.map(u => r2(u * rate)); }
  const p = d as Extract<DetailLine, { kind: "payroll" }>;
  return Array.from({ length: 12 }, (_, i) => {
    if (i < p.startMonth || i > p.endMonth) return 0;
    const raised = p.raiseMonth !== null && i >= p.raiseMonth ? 1 + p.raisePct / 100 : 1;
    return r2(p.headcount * (p.annualSalary / 12) * raised * (1 + p.burdenPct / 100));
  });
}

/** Can this line use a total as its base? Not if the total includes the line's own category (it would depend on itself). */
export function totalAllowed(category: Category, total: TotalKey) {
  const t = TOTAL_CATS[total];
  return !t.plus.includes(category) && !t.minus.includes(category);
}
export function driverLabel(dr: AccountDriver, names: Map<string, string>) {
  const base = dr.base.kind === "total" ? TOTAL_LABEL[dr.base.total].toLowerCase() : names.get(dr.base.id) ?? "an account";
  return `${dr.pct}% of ${base}${dr.lagMonths ? `, ${dr.lagMonths} month${dr.lagMonths > 1 ? "s" : ""} later` : ""}`;
}

/** The prior fiscal year's monthly amounts for an account or total (for lagged months at the start of the year). */
export type PriorYear = { account: (id: string) => number[] | null; total: (t: TotalKey) => number[] };
export function priorYearFrom(prior: MonthlyByAccount | null | undefined): PriorYear {
  const acc = (id: string) => prior?.accounts.find(a => a.id === id)?.values.map(v => v ?? 0) ?? null;
  const tot = (t: TotalKey) => Array.from({ length: 12 }, (_, i) => (prior?.accounts ?? []).reduce((s, a) => {
    const v = a.values[i] ?? 0; return s + (TOTAL_CATS[t].plus.includes(a.category) ? v : TOTAL_CATS[t].minus.includes(a.category) ? -v : 0); }, 0));
  return { account: acc, total: tot };
}

/**
 * Share of the year (fractions summing to 1) for each fiscal month, from an account's last 12 closed months,
 * matched by calendar month. Null if the account had no positive activity.
 */
export function historyWeights(h: RatioHistory | null | undefined, id: string, fiscalMonths: string[]): number[] | null {
  if (!h) return null;
  const acc = h.accounts.find(a => a.id === id); if (!acc) return null;
  const byCal = new Map<string, number>();
  h.months.slice(-12).forEach((m, k) => { const i = h.months.length - Math.min(12, h.months.length) + k; byCal.set(m.slice(5, 7), Math.max(0, acc.values[i] ?? 0)); });
  const raw = fiscalMonths.map(m => byCal.get(m.slice(5, 7)) ?? 0), tot = raw.reduce((a, b) => a + b, 0);
  return tot > 0 ? raw.map(v => v / tot) : null;
}
export function spreadAmounts(sp: Spread, histWeights: number[] | null): { amounts: number[]; note: string | null } {
  let w: number[] | null = null, note: string | null = null;
  if (sp.method === "history") { w = histWeights; if (!w) note = "no activity in the last 12 months to copy, so it is spread evenly"; }
  else if (sp.method === "manual") {
    const tot = (sp.weights ?? []).reduce((a, b) => a + Math.max(0, b), 0);
    if (sp.weights?.length === 12 && tot > 0) w = sp.weights.map(x => Math.max(0, x) / tot); else note = "the monthly %s are empty, so it is spread evenly";
  }
  w ??= Array(12).fill(1 / 12) as number[];
  // Round to cents and put any rounding difference in the last month so the year adds up exactly.
  const amounts = w.map(x => r2(sp.annual * x));
  amounts[11] = r2(amounts[11]! + sp.annual - amounts.reduce((a, b) => a + b, 0));
  return { amounts, note };
}

export type Resolved = { lines: BudgetLine[]; problems: { id: string; message: string }[] };
/**
 * Recomputes every driven or detailed line's 12 amounts. Plain lines keep their amounts.
 * Order of precedence: driver, then detail lines, then annual spread, then typed amounts. Cycles and missing bases are reported and the line keeps its stored amounts.
 */
export function resolveBudget(lines: BudgetLine[], prior?: PriorYear, seasonal?: (id: string) => number[] | null): Resolved {
  const byId = new Map(lines.map(l => [l.id, l]));
  const out = new Map<string, number[]>(), problems: Resolved["problems"] = [];
  const visiting = new Set<string>();
  const fail = (l: BudgetLine, message: string) => { if (!problems.some(p => p.id === l.id)) problems.push({ id: l.id, message }); return l.amounts.map(r2); };
  const totalOf = (t: TotalKey): number[] | null => {
    const acc = Array(12).fill(0) as number[];
    for (const l of lines) {
      const sign = TOTAL_CATS[t].plus.includes(l.category) ? 1 : TOTAL_CATS[t].minus.includes(l.category) ? -1 : 0;
      if (!sign) continue;
      const v = value(l); if (!v) return null;
      v.forEach((x, i) => { acc[i] += sign * x; });
    }
    return acc;
  };
  function value(l: BudgetLine): number[] | null {
    const done = out.get(l.id); if (done) return done;
    if (visiting.has(l.id)) return null; // cycle
    visiting.add(l.id);
    let v: number[];
    if (l.driver) {
      const dr = l.driver;
      let base: number[] | null, priorBase: number[] | null;
      if (dr.base.kind === "total") {
        if (!totalAllowed(l.category, dr.base.total)) { visiting.delete(l.id); v = fail(l, `${l.name} can't be a % of ${TOTAL_LABEL[dr.base.total].toLowerCase()} because that total includes it.`); out.set(l.id, v); return v; }
        base = totalOf(dr.base.total); priorBase = prior ? prior.total(dr.base.total) : null;
      } else {
        const b = byId.get(dr.base.id);
        if (!b || b.id === l.id) { visiting.delete(l.id); v = fail(l, `${l.name}: the account it depends on is not in the budget.`); out.set(l.id, v); return v; }
        base = value(b); priorBase = prior?.account(b.id) ?? null;
      }
      if (!base) { visiting.delete(l.id); v = fail(l, `${l.name}: its dependencies go round in a circle. Change one of them to fixed amounts.`); out.set(l.id, v); return v; }
      const lag = dr.lagMonths;
      v = Array.from({ length: 12 }, (_, i) => r2((i - lag >= 0 ? base![i - lag]! : priorBase?.[12 + i - lag] ?? 0) * dr.pct / 100));
    } else if (l.details?.length) {
      v = Array(12).fill(0) as number[];
      for (const d of l.details) detailAmounts(d).forEach((x, i) => { v[i] = r2(v[i]! + x); });
    } else if (l.spread) {
      const sp = spreadAmounts(l.spread, seasonal?.(l.id) ?? null);
      if (sp.note) problems.push({ id: l.id, message: `${l.name}: ${sp.note}.` });
      v = sp.amounts;
    } else v = l.amounts.map(r2);
    visiting.delete(l.id);
    out.set(l.id, v);
    return v;
  }
  for (const l of lines) if (!out.has(l.id)) { const v = value(l); if (!v) out.set(l.id, fail(l, `${l.name}: its dependencies go round in a circle. Change one of them to fixed amounts.`)); }
  return { lines: lines.map(l => ({ ...l, amounts: out.get(l.id)! })), problems };
}

/** History for suggesting ratios: closed months, oldest first, with each account's actuals aligned. */
export type RatioHistory = { months: string[]; accounts: { id: string; category: Category; values: (number | null)[] }[] };
/** The ratio (in %) of target to base over the last 12 closed months, base shifted by lag. Null if the base is zero. */
export function suggestRatio(h: RatioHistory, targetId: string, base: BaseRef, lagMonths: number): { pct: number; months: number } | null {
  const n = h.months.length;
  const target = h.accounts.find(a => a.id === targetId);
  if (!target || n === 0) return null;
  const baseAt = (i: number) => {
    if (base.kind === "account") return h.accounts.find(a => a.id === base.id)?.values[i] ?? 0;
    const t = TOTAL_CATS[base.total];
    return h.accounts.reduce((s, a) => s + (t.plus.includes(a.category) ? a.values[i] ?? 0 : t.minus.includes(a.category) ? -(a.values[i] ?? 0) : 0), 0);
  };
  let num = 0, den = 0, used = 0;
  for (let i = Math.max(lagMonths, n - 12); i < n; i++) { num += target.values[i] ?? 0; den += baseAt(i - lagMonths); used++; }
  if (!den || !used) return null;
  return { pct: Math.round((num / den) * 10000) / 100, months: used };
}

/** PriorYear built from closed history (for previews in the browser): months = last fiscal year's 12 months. */
export function priorYearFromHistory(h: RatioHistory | null | undefined, priorMonths: string[]): PriorYear {
  const pos = priorMonths.map(m => h?.months.indexOf(m) ?? -1);
  const acc = (id: string) => { const a = h?.accounts.find(x => x.id === id); return a ? pos.map(p => (p >= 0 ? a.values[p] ?? 0 : 0)) : null; };
  const tot = (t: TotalKey) => pos.map(p => (p < 0 || !h ? 0 : h.accounts.reduce((s, a) => s + (TOTAL_CATS[t].plus.includes(a.category) ? a.values[p] ?? 0 : TOTAL_CATS[t].minus.includes(a.category) ? -(a.values[p] ?? 0) : 0), 0)));
  return { account: acc, total: tot };
}
export const newId = (p: string) => `${p}${Math.random().toString(36).slice(2, 9)}`;
