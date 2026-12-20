"use client";
import { useState } from "react";

// Validated categorical slots 1-3 (adjacent-pair safe for lines); identity is also given by the legend and tooltip text.
export const SERIES_COLORS = ["#257de0", "#f47230", "#00b894"];
export type ValueFormat = "money" | "percent" | "days" | "ratio";
function fmtValue(v: number, currency: string, format: ValueFormat, short: boolean): string {
  if (format === "percent") return `${(v * 100).toFixed(short ? 0 : 1)}%`;
  if (format === "days") return `${v.toFixed(0)}${short ? "d" : " days"}`;
  if (format === "ratio") return `${v.toFixed(2)}x`;
  return short ? compact(v, currency) : full(v, currency);
}
const compact = (v: number, currency: string) => new Intl.NumberFormat("en-US", { style: "currency", currency: /^[A-Z]{3}$/.test(currency) ? currency : "USD", notation: "compact", maximumFractionDigits: 1 }).format(v);
const full = (v: number, currency: string) => new Intl.NumberFormat("en-US", { style: "currency", currency: /^[A-Z]{3}$/.test(currency) ? currency : "USD", maximumFractionDigits: 0 }).format(v);

export function LineChart({ title, labels, series, currency, zeroLine = true, format = "money" }: {
  title: string; labels: string[]; series: { name: string; values: (number | null)[] }[]; currency: string; zeroLine?: boolean; format?: ValueFormat;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 560, H = 210, L = 58, R = 12, T = 12, B = 26;
  const vals = series.flatMap(s => s.values).filter((v): v is number => v !== null);
  if (!vals.length) return null;
  let lo = Math.min(zeroLine ? 0 : Infinity, ...vals), hi = Math.max(zeroLine ? 0 : -Infinity, ...vals);
  if (lo === hi) hi = lo + 1;
  const pad = (hi - lo) * 0.08; hi += pad; lo -= lo < 0 || !zeroLine ? pad : 0;
  const y = (v: number) => T + (hi - v) / (hi - lo) * (H - T - B);
  const step = (W - L - R) / Math.max(1, labels.length - 1), x = (i: number) => L + step * i;
  return <figure className="mc-chart">
    <figcaption><span className="mc-title">{title}</span>
      {series.length > 1 ? <span className="mc-legend">{series.map((s, i) => <span key={s.name}><i style={{ background: SERIES_COLORS[i] }} />{s.name}</span>)}</span> : null}</figcaption>
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title} onMouseLeave={() => setHover(null)}>
      {[lo, (lo + hi) / 2, hi].map((t, i) => <g key={i}><line x1={L} x2={W - R} y1={y(t)} y2={y(t)} stroke="#eceee8" /><text x={L - 6} y={y(t) + 4} fontSize="10" fill="#6b766d" textAnchor="end">{fmtValue(t, currency, format, true)}</text></g>)}
      {lo < 0 && hi > 0 ? <line x1={L} x2={W - R} y1={y(0)} y2={y(0)} stroke="#b9bfb5" /> : null}
      {labels.map((l, i) => (i % 2 === (labels.length - 1) % 2 ? <text key={l + i} x={x(i)} y={H - 8} fontSize="10" fill="#6b766d" textAnchor="middle">{l}</text> : null))}
      {series.map((s, si) => <g key={s.name}>
        <polyline points={s.values.map((v, i) => (v === null ? null : `${x(i)},${y(v)}`)).filter(Boolean).join(" ")} fill="none" stroke={SERIES_COLORS[si]} strokeWidth={2} strokeLinejoin="round" />
        {s.values.map((v, i) => (v === null ? null : <circle key={i} cx={x(i)} cy={y(v)} r={hover === i ? 4.5 : 2.5} fill={SERIES_COLORS[si]} stroke="#fff" strokeWidth={1.5} />))}
      </g>)}
      {hover !== null ? <line x1={x(hover)} x2={x(hover)} y1={T} y2={H - B} stroke="#9aa39c" strokeDasharray="3 3" /> : null}
      {labels.map((l, i) => <rect key={`h${i}`} x={x(i) - step / 2} y={T} width={step} height={H - T - B} fill="transparent" tabIndex={0}
        onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} aria-label={`${l}: ${series.map(s => `${s.name} ${s.values[i] === null ? "n/a" : fmtValue(s.values[i]!, currency, format, false)}`).join(", ")}`} />)}
    </svg>
    <div className="mc-tip" role="status">{hover === null ? <span className="mc-idle">Hover a month for exact figures</span> : <>
      <strong>{labels[hover]}</strong>{series.map((s, i) => <span key={s.name}><i style={{ background: SERIES_COLORS[i] }} />{s.name}: {s.values[hover] === null ? "n/a" : fmtValue(s.values[hover]!, currency, format, false)}</span>)}</>}</div>
  </figure>;
}

/** Tiny trend line for KPI tiles; the tile's text carries the value, this only shows the shape. */
export function Sparkline({ values, label }: { values: (number | null)[]; label: string }) {
  const pts = values.map((v, i) => [i, v] as const).filter((p): p is readonly [number, number] => p[1] !== null);
  if (pts.length < 2) return null;
  const lo = Math.min(...pts.map(p => p[1])), hi = Math.max(...pts.map(p => p[1])), W = 120, H = 32;
  const x = (i: number) => (i / (values.length - 1)) * (W - 4) + 2, y = (v: number) => hi === lo ? H / 2 : H - 3 - ((v - lo) / (hi - lo)) * (H - 6);
  const last = pts[pts.length - 1]!;
  return <svg className="mc-spark" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
    <polyline points={pts.map(p => `${x(p[0])},${y(p[1])}`).join(" ")} fill="none" stroke={SERIES_COLORS[0]} strokeWidth={2} strokeLinejoin="round" />
    <circle cx={x(last[0])} cy={y(last[1])} r={3} fill={SERIES_COLORS[0]} stroke="#fff" strokeWidth={1.5} />
  </svg>;
}
