"use client";
import { useMemo, useState } from "react";
import { UserButton } from "@clerk/nextjs";
import type { PortalView, TrendPoint } from "@/lib/portal/types";
import type { Kpi } from "@/lib/report-packs/kpis";
import type { SheetTab } from "@/lib/report-packs/layout";
import type { FpaPayload } from "@/lib/fpa/output";
import { LineChart } from "./mini-charts";

const SERIES = ["#257de0", "#f47230"]; // validated categorical slots 1-2
const money = (v: number, currency: string, compact = false) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: /^[A-Z]{3}$/.test(currency) ? currency : "USD",
    maximumFractionDigits: compact || Math.abs(v) >= 1000 ? 0 : 2, notation: compact ? "compact" : "standard" }).format(v);
function fmt(k: Pick<Kpi, "format">, v: number | null | undefined, currency: string): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "–";
  switch (k.format) {
    case "money": return money(v, currency);
    case "percent": return `${(v * 100).toFixed(1)}%`;
    case "days": return `${v.toFixed(0)} days`;
    case "ratio": return `${v.toFixed(2)}x`;
    case "months": return `${v.toFixed(1)} months`;
  }
}
const TILE_ORDER = ["Revenue (month)", "Gross margin (month)", "EBITDA (month)", "Net income (month)", "Cash (bank balances)",
  "Revenue (fiscal YTD)", "Net income (YTD)", "Accounts receivable", "Accounts payable", "DSO (days sales outstanding)", "Current ratio", "Cash runway at this month's burn"];

function Tiles({ kpis, currency }: { kpis: Kpi[]; currency: string }) {
  const tiles = TILE_ORDER.map(n => kpis.find(k => k.name === n)).filter((k): k is Kpi => !!k && k.value !== null);
  return <section className="pt-tiles" aria-label="Key figures">{tiles.map(k => {
    const delta = k.compare !== undefined && k.compare !== null && k.value !== null && k.format === "money" && k.compare !== 0 ? (k.value - k.compare) / Math.abs(k.compare) : null;
    return <div className="pt-tile" key={k.name}>
      <div className="pt-tile-label">{k.name.replace(" (month)", "").replace(" (bank balances)", "")}</div>
      <div className="pt-tile-value">{fmt(k, k.value, currency)}</div>
      {k.compare !== undefined && k.compare !== null ? <div className="pt-tile-sub">
        {k.compareLabel}: {fmt(k, k.compare, currency)}{delta !== null ? <span className={delta >= 0 ? "pt-up" : "pt-down"}> {delta >= 0 ? "▲" : "▼"} {Math.abs(delta * 100).toFixed(0)}%</span> : null}
      </div> : null}
    </div>;
  })}</section>;
}

type Series = { name: string; key: keyof TrendPoint };
function TrendChart({ title, data, series, kind, currency }: { title: string; data: TrendPoint[]; series: Series[]; kind: "bar" | "line"; currency: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 560, H = 220, L = 56, R = 12, T = 12, B = 28;
  const vals = data.flatMap(d => series.map(s => d[s.key] as number | null)).filter((v): v is number => v !== null);
  if (!vals.length) return null;
  let lo = Math.min(0, ...vals), hi = Math.max(0, ...vals);
  if (lo === hi) hi = lo + 1;
  const pad = (hi - lo) * 0.08; hi += pad; if (lo < 0) lo -= pad;
  const y = (v: number) => T + (hi - v) / (hi - lo) * (H - T - B);
  const slot = (W - L - R) / data.length, x = (i: number) => L + slot * i + slot / 2;
  const ticks = [lo, (lo + hi) / 2, hi].map(v => Math.round(v));
  const bw = Math.max(4, Math.min(14, (slot - 8) / series.length - 2));
  return <figure className="pt-chart">
    <figcaption><span className="pt-chart-title">{title}</span>
      {series.length > 1 ? <span className="pt-legend">{series.map((s, i) => <span key={s.name}><i style={{ background: SERIES[i] }} />{s.name}</span>)}</span> : null}
    </figcaption>
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${title}, last 12 months`} onMouseLeave={() => setHover(null)}>
      {ticks.map((t, i) => <g key={i}><line x1={L} x2={W - R} y1={y(t)} y2={y(t)} className="pt-grid" /><text x={L - 6} y={y(t) + 4} className="pt-axis" textAnchor="end">{money(t, currency, true)}</text></g>)}
      <line x1={L} x2={W - R} y1={y(0)} y2={y(0)} className="pt-zero" />
      {data.map((d, i) => <text key={d.month} x={x(i)} y={H - 8} className="pt-axis" textAnchor="middle">{i % 2 === data.length % 2 ? "" : d.label}</text>)}
      {kind === "bar" ? series.map((s, si) => data.map((d, i) => {
        const v = d[s.key] as number | null; if (v === null) return null;
        const x0 = x(i) - (series.length * (bw + 2)) / 2 + si * (bw + 2), top = Math.min(y(v), y(0)), h = Math.max(1, Math.abs(y(v) - y(0)));
        return <rect key={`${s.name}${i}`} x={x0} y={top} width={bw} height={h} rx={Math.min(4, bw / 2)} fill={SERIES[si]} />;
      })) : series.map((s, si) => {
        const pts = data.map((d, i) => (d[s.key] === null ? null : `${x(i)},${y(d[s.key] as number)}`)).filter(Boolean);
        return <g key={s.name}><polyline points={pts.join(" ")} fill="none" stroke={SERIES[si]} strokeWidth={2} strokeLinejoin="round" />
          {data.map((d, i) => d[s.key] === null ? null : <circle key={i} cx={x(i)} cy={y(d[s.key] as number)} r={hover === i ? 4.5 : 3} fill={SERIES[si]} stroke="#fff" strokeWidth={2} />)}</g>;
      })}
      {hover !== null ? <line x1={x(hover)} x2={x(hover)} y1={T} y2={H - B} className="pt-cross" /> : null}
      {data.map((d, i) => <rect key={`hit${i}`} x={L + slot * i} y={T} width={slot} height={H - T - B} fill="transparent" onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} tabIndex={0} aria-label={`${d.label}: ${series.map(s => `${s.name} ${d[s.key] === null ? "n/a" : money(d[s.key] as number, currency)}`).join(", ")}`} />)}
    </svg>
    {hover !== null ? <div className="pt-tip" role="status"><strong>{data[hover]!.label}</strong>{series.map((s, i) => <span key={s.name}><i style={{ background: SERIES[i] }} />{s.name}: {data[hover]![s.key] === null ? "n/a" : money(data[hover]![s.key] as number, currency)}</span>)}</div>
      : <div className="pt-tip pt-tip-idle">Hover a month for exact figures</div>}
  </figure>;
}

function cellText(c: SheetTab["rows"][number]["cells"][number], currency: string): string {
  if (c.v === null || c.v === "") return "";
  if (typeof c.v === "string") return c.v;
  if (c.f === "percent") return `${(c.v * 100).toFixed(1)}%`;
  if (c.f === "money") return c.v < 0 ? `(${money(-c.v, currency)})` : money(c.v, currency);
  return String(c.v);
}
function csv(tab: SheetTab): string {
  return tab.rows.map(r => r.cells.map(c => { const s = c.v === null ? "" : String(c.v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(",")).join("\n");
}
function ReportTable({ tab, currency }: { tab: SheetTab; currency: string }) {
  return <div className="pt-table-wrap" tabIndex={0} role="region" aria-label={tab.title}><table className="pt-table"><tbody>
    {tab.rows.map((r, i) => r.style === "blank" ? <tr key={i} className="pt-blank"><td /></tr> :
      <tr key={i} className={`pt-row-${r.style}`}>{r.cells.map((c, j) => {
        const Tag = r.style === "header" ? "th" : "td";
        return <Tag key={j} className={typeof c.v === "number" ? "pt-num" : undefined} style={j === 0 && typeof c.v === "string" ? { paddingLeft: 10 + (c.v.match(/^ */)?.[0].length ?? 0) * 3 } : undefined}>{cellText(c, currency).trimStart()}</Tag>;
      })}</tr>)}
  </tbody></table></div>;
}

const ml = (m: string) => `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m.slice(5, 7)) - 1]} ${m.slice(2, 4)}`;
function PlanSection({ plan, firmName }: { plan: NonNullable<PortalView["plan"]>; firmName: string }) {
  const p: FpaPayload = plan.payload;
  const m = (v: number | null) => (v === null ? "–" : money(v, p.currency));
  const totals = p.bva.filter(r => r.kind === "total");
  return <section className="pt-section">
    <div className="pt-section-head"><h2>Plan &amp; forecast, {p.fyLabel}</h2><span className="pt-meta">Published {new Date(plan.publishedAt).toLocaleDateString()}</span></div>
    {plan.commentary ? <div className="pt-card pt-note"><h2>Notes from {firmName}</h2><p>{plan.commentary}</p></div> : null}
    <div className="pt-table-wrap" style={{ marginTop: 10 }}><table className="pt-table"><tbody>
      <tr className="pt-row-header"><th>Budget vs actual, year to date ({p.closedMonths} month{p.closedMonths === 1 ? "" : "s"})</th><th>Actual</th><th>Budget</th><th>Variance</th><th>Full-year budget</th></tr>
      {totals.map(r => <tr key={r.key} className={r.key === "netIncome" ? "pt-row-total" : ""}><td>{r.label}</td><td className="pt-num">{m(r.ytd.actual)}</td><td className="pt-num">{m(r.ytd.budget)}</td>
        <td className={`pt-num ${r.ytd.favorable === null ? "" : r.ytd.favorable ? "pt-up" : "pt-down"}`}>{r.ytd.variance === null ? "–" : `${r.ytd.favorable === null ? "" : r.ytd.favorable ? "▲ " : "▼ "}${m(r.ytd.variance)}`}</td><td className="pt-num">{m(r.fullYearBudget)}</td></tr>)}
    </tbody></table></div>
    {p.scenarios.length ? <>
      <div className="pt-tiles" style={{ marginTop: 14 }}>{p.scenarios.map(s => <div className="pt-tile" key={s.key}>
        <div className="pt-tile-label">{s.label} scenario, {ml(s.startMonth)} – {ml(s.endMonth)}</div>
        <div className="pt-tile-value">{m(s.totals.netIncome)}</div>
        <div className="pt-tile-sub">Net income · revenue {m(s.totals.revenue)}{s.totals.operatingIncome !== undefined ? ` · net operating income ${m(s.totals.operatingIncome)}` : ""}</div>
        <div className="pt-tile-sub">Ending cash {m(s.endingCash)} · runway {s.runwayMonths === null ? `beyond ${ml(s.endMonth)}` : `${s.runwayMonths} months`}</div>
      </div>)}</div>
      <div className="pt-charts">
        <LineChart title="Projected cash balance" labels={p.scenarios[0]!.months.map(x => ml(x.month))} currency={p.currency} series={p.scenarios.map(s => ({ name: s.label, values: s.months.map(x => x.cash) }))} />
        <LineChart title="Projected revenue" labels={p.scenarios[0]!.months.map(x => ml(x.month))} currency={p.currency} series={p.scenarios.map(s => ({ name: s.label, values: s.months.map(x => x.revenue) }))} />
      </div>
      <PlanCashFlow p={p} />
    </> : null}
  </section>;
}

function PlanCashFlow({ p }: { p: FpaPayload }) {
  const [k, setK] = useState(0);
  const s = p.scenarios[Math.min(k, p.scenarios.length - 1)];
  if (!s || !("operating" in (s.months[0] ?? {}))) return null; // older published plans have no cash flow detail
  const m = (v: number) => money(v, p.currency);
  const row = (label: string, f: (x: (typeof s.months)[number]) => number, cls = "", total = true) => <tr className={cls}><td>{label}</td>
    {s.months.map(x => <td key={x.month} className={`pt-num ${f(x) < 0 && label === "Closing cash" ? "pt-down" : ""}`}>{m(f(x))}</td>)}
    <td className="pt-num">{total ? m(s.months.reduce((a, x) => a + f(x), 0)) : ""}</td></tr>;
  return <div style={{ marginTop: 14 }}>
    <div className="pt-section-head"><h2>Projected cash flow</h2>
      <div className="pt-tabs" role="tablist">{p.scenarios.map((x, i) => <button key={x.key} role="tab" aria-selected={i === k} className={i === k ? "is-on" : ""} onClick={() => setK(i)}>{x.label}</button>)}</div></div>
    <div className="pt-table-wrap"><table className="pt-table"><tbody>
      <tr className="pt-row-header"><th></th>{s.months.map(x => <th key={x.month}>{ml(x.month)}</th>)}<th>Period total</th></tr>
      {row("Net income", x => x.netIncome)}
      {row("Cash from operations", x => x.operating, "pt-row-total")}
      {row("Investing", x => x.investing)}
      {row("Financing", x => x.financing)}
      {row("Other one-off items", x => x.other)}
      {row("Closing cash", x => x.cash, "pt-row-total", false)}
    </tbody></table></div></div>;
}

export default function PortalDashboard({ view }: { view: PortalView }) {
  const p = view.selected?.payload;
  const tabs = useMemo(() => p?.tabs ?? [], [p]);
  const budget = tabs.find(t => t.title === "Budget vs Actual YTD");
  const reports = tabs.filter(t => t !== budget);
  const [active, setActive] = useState(0);
  const current = reports[Math.min(active, reports.length - 1)];
  const download = (tab: SheetTab) => {
    const url = URL.createObjectURL(new Blob([csv(tab)], { type: "text/csv" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: `${view.company.name} - ${tab.title} - ${p?.month}.csv` });
    a.click(); URL.revokeObjectURL(url);
  };
  return <main className="pt-main">
    {view.preview ? <div className="pt-preview">Preview: this is what {view.company.name}&apos;s invited users see.</div> : null}
    <header className="pt-top">
      <div className="pt-brandline">{view.logoUrl ? <img src={view.logoUrl} alt={view.firmName} className="pt-logo" /> : <span className="pt-brand">{view.firmName}</span>}</div>
      <UserButton />
    </header>
    <div className="pt-head">
      <div><div className="pt-eyebrow">Financial dashboard</div><h1 className="pt-h1">{view.company.name}</h1></div>
      {view.months.length ? <label className="pt-month">Month
        <select value={view.selected?.month ?? ""} onChange={(e) => { const u = new URL(window.location.href); u.searchParams.set("month", e.target.value); window.location.href = u.toString(); }}>
          {view.months.map(m => <option key={m.month} value={m.month}>{m.label}</option>)}
        </select></label> : null}
    </div>
    {!p ? <section className="pt-card pt-empty"><h2>Nothing published yet</h2><p>{view.firmName} hasn&apos;t published a month for {view.company.name} yet. You&apos;ll see your figures here as soon as they do.</p></section> : <>
      <p className="pt-meta">{p.monthLabel} · {p.basis} basis · {p.currency} · published {new Date(view.selected!.publishedAt).toLocaleDateString()}</p>
      {view.selected?.commentary ? <section className="pt-card pt-note"><h2>Notes from {view.firmName}</h2><p>{view.selected.commentary}</p></section> : null}
      <Tiles kpis={p.kpis} currency={p.currency} />
      <section className="pt-charts" aria-label="Trends, last 12 months">
        <TrendChart title="Revenue and net income" kind="bar" data={p.trend} currency={p.currency} series={[{ name: "Revenue", key: "revenue" }, { name: "Net income", key: "netIncome" }]} />
        <TrendChart title="Cash" kind="line" data={p.trend} currency={p.currency} series={[{ name: "Cash", key: "cash" }]} />
        <TrendChart title="Receivables and payables" kind="line" data={p.trend} currency={p.currency} series={[{ name: "Receivables (AR)", key: "ar" }, { name: "Payables (AP)", key: "ap" }]} />
        <TrendChart title="Gross profit" kind="bar" data={p.trend} currency={p.currency} series={[{ name: "Gross profit", key: "grossProfit" }]} />
      </section>
      {budget ? <section className="pt-section"><div className="pt-section-head"><h2>Budget vs actual, year to date</h2><button type="button" className="pt-btn" onClick={() => download(budget)}>Download CSV</button></div><ReportTable tab={budget} currency={p.currency} /></section> : null}
      {current ? <section className="pt-section">
        <div className="pt-section-head"><h2>Reports</h2><span><button type="button" className="pt-btn" onClick={() => download(current)}>Download CSV</button> <button type="button" className="pt-btn" onClick={() => window.print()}>Print / Save PDF</button></span></div>
        <div className="pt-tabs" role="tablist">{reports.map((t, i) => <button key={t.title} role="tab" aria-selected={t === current} className={t === current ? "is-on" : ""} onClick={() => setActive(i)}>{t.title}</button>)}</div>
        <ReportTable tab={current} currency={p.currency} />
      </section> : null}
    </>}
    {view.plan ? <PlanSection plan={view.plan} firmName={view.firmName} /> : null}
    <footer className="pt-foot">Prepared by {view.firmName} from QuickBooks Online.</footer>
  </main>;
}
