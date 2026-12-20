// Parses a QuickBooks General Ledger report (one account) into vendor detail lines by fiscal month. Pure.
import type { DetailLine } from "./drivers";
type GlRow = { Rows?: { Row?: GlRow[] }; ColData?: { value?: string }[] };
type Gl = { Columns?: { Column?: { ColTitle?: string; MetaData?: { Name?: string; Value?: string }[] }[] }; Rows?: { Row?: GlRow[] } };
/** Top 12 vendors with monthly amounts (aligned to months), the rest summed as "Other vendors". Null if the columns are missing. */
export function vendorLinesFromGl(raw: unknown, months: string[], idPrefix = `v${Date.now().toString(36)}`): DetailLine[] | null {
  const gl = (raw ?? {}) as Gl;
  const cols = (gl.Columns?.Column ?? []).map(c => c.MetaData?.find(m => m.Name === "ColKey")?.Value ?? c.ColTitle ?? "");
  const iDate = cols.indexOf("tx_date"), iName = cols.indexOf("name"), iVend = cols.indexOf("vend_name"), iAmt = cols.indexOf("subt_nat_amount");
  if (iDate < 0 || iAmt < 0) return null;
  const totals = new Map<string, number[]>();
  const walk = (rows: GlRow[] | undefined) => { for (const r of rows ?? []) {
    if (r.Rows?.Row) walk(r.Rows.Row);
    const c = r.ColData; if (!c) continue;
    const date = c[iDate]?.value ?? "", amt = Number(c[iAmt]?.value ?? "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(amt) || amt === 0) continue;
    const idx = months.indexOf(date.slice(0, 7)); if (idx < 0) continue;
    const who = ((iVend >= 0 ? c[iVend]?.value : "") || (iName >= 0 ? c[iName]?.value : "") || "").trim() || "No vendor named";
    const arr = totals.get(who) ?? (Array(12).fill(0) as number[]); arr[idx]! += amt; totals.set(who, arr);
  } };
  walk(gl.Rows?.Row);
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const sorted = [...totals.entries()].map(([name, v]) => ({ name, v: v.map(r2), t: v.reduce((a, b) => a + b, 0) }))
    .filter(x => Math.abs(x.t) >= 0.01).sort((a, b) => Math.abs(b.t) - Math.abs(a.t) || a.name.localeCompare(b.name));
  const top = sorted.slice(0, 12), rest = sorted.slice(12);
  const out: DetailLine[] = top.map((x, i) => ({ id: `${idPrefix}${i}`, kind: "vendor", label: x.name.slice(0, 120), amounts: x.v }));
  if (rest.length) out.push({ id: `${idPrefix}r`, kind: "vendor", label: `Other vendors (${rest.length})`, amounts: Array.from({ length: 12 }, (_, i) => r2(rest.reduce((s, x) => s + x.v[i]!, 0))) });
  return out;
}
