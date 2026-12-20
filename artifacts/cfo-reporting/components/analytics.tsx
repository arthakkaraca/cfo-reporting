"use client";
import { useEffect, useRef, useState } from "react";
import type { AnalyticsView } from "@/lib/analytics/service";
import type { BenchmarkKey } from "@/lib/analytics/engine";
import { LineChart, Sparkline, type ValueFormat } from "./mini-charts";
import "./fpa.css";
import "./analytics.css";

type Data = NonNullable<AnalyticsView["data"]>;
type Drill = Data["revenueAccounts"];
const ml = (m: string) => `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m.slice(5, 7)) - 1]} ${m.slice(2, 4)}`;
const TABS = [["overview", "Overview"], ["trends", "Trends & ratios"], ["revenue", "Revenue"], ["expenses", "Expenses"], ["benchmarks", "Benchmarks"], ["report", "PDF report"]] as const;
type Tab = (typeof TABS)[number][0];

export default function Analytics({ initial }: { initial: AnalyticsView }) {
  const [view, setView] = useState(initial);
  const [tab, setTab] = useState<Tab>("overview");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const api = `/api/companies/${encodeURIComponent(view.company.id)}/analytics`;
  const d = view.data, cur = d?.currency ?? "USD";
  const money = (v: number | null | undefined) => (v === null || v === undefined ? "–" : new Intl.NumberFormat("en-US", { style: "currency", currency: /^[A-Z]{3}$/.test(cur) ? cur : "USD", maximumFractionDigits: 0 }).format(v));
  const pct = (v: number | null | undefined, signed = false) => (v === null || v === undefined ? "–" : `${signed && v > 0 ? "+" : ""}${(v * 100).toFixed(1)}%`);

  async function act(body: Record<string, unknown>, label: string) {
    setBusy(label); setError(null); setMessage(null);
    try {
      const res = await fetch(api, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const out = await res.json().catch(() => null) as (AnalyticsView & { message?: string; error?: string }) | null;
      if (!res.ok || !out) { setError(out?.error ?? `Request failed (${res.status}).`); return false; }
      setView(out); if (out.message) setMessage(out.message); return true;
    } catch { setError("The request did not complete. Please try again."); return false; }
    finally { setBusy(null); }
  }
  // Refresh automatically when the saved analytics are more than a day old (the nightly job may not be set up).
  const autoTried = useRef(false);
  useEffect(() => {
    if (autoTried.current || !view.stale || !view.canEdit || !view.qboConnected) return;
    autoTried.current = true;
    void act({ action: "refresh" }, "refresh");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const last = d?.metrics[d.metrics.length - 1];
  return <main className="co-body fpa an" aria-busy={!!busy}>
    <div className="co-eyebrow">Analytics / {view.company.name}</div>
    <h1>Executive analytics</h1>
    <section className="fpa-bar">
      {view.canEdit ? <button type="button" className="co-btn co-btn-sm co-btn-quiet" disabled={!!busy || !view.qboConnected} onClick={() => act({ action: "refresh" }, "refresh")}>
        {busy === "refresh" ? "Refreshing from QuickBooks…" : "Refresh from QuickBooks"}</button> : null}
      <span className="fpa-muted">{view.refreshedAt ? `Data as of ${new Date(view.refreshedAt).toLocaleString()}` : "Not loaded yet"}{d ? ` · 24 months through ${ml(d.lastClosedMonth)} · ${d.basis} basis` : ""}</span>
    </section>
    {!view.qboConnected ? <div className="co-notice is-error">QuickBooks is not connected for this company. Connect it under Accounting / Companies.</div> : null}
    {view.lastError && !busy ? <div className="co-notice is-error">Last refresh failed: {view.lastError}</div> : null}
    {error ? <div className="co-notice is-error" role="alert">{error}</div> : null}
    {message ? <div className="co-notice" role="status">{message}</div> : null}
    {!d ? <p className="co-copy" style={{ marginTop: 18 }}>{busy === "refresh" ? "Pulling 24 months of figures from QuickBooks. This takes up to a minute the first time." : "No analytics yet. Refresh to load 24 months from QuickBooks."}</p> : <>
      <div className="pt-tabs an-tabs" role="tablist">{TABS.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "is-on" : ""} onClick={() => setTab(k)}>{l}</button>)}</div>
      {tab === "overview" && last ? <Overview d={d} money={money} pct={pct} /> : null}
      {tab === "trends" ? <Trends d={d} money={money} pct={pct} /> : null}
      {tab === "revenue" ? <>
        <DrillTable title="Revenue by account" rows={d.revenueAccounts} money={money} pct={pct} months={d.months} currency={cur} />
        <DrillTable title="Revenue by customer" rows={d.customers} money={money} pct={pct} empty="QuickBooks didn't return a sales-by-customer report for this company." concentration />
        <DrillTable title="Revenue by product / service" rows={d.products} money={money} pct={pct} empty="QuickBooks didn't return a sales-by-product report (products and services may not be used)." />
      </> : null}
      {tab === "expenses" ? <>
        {d.spikes.length ? <section className="pt-card an-spikes"><h2>Unusual spend in {ml(d.lastClosedMonth)}</h2>
          <ul>{d.spikes.map(s => <li key={s.name}><strong>{s.name}</strong>: {money(s.latest)} vs a 6-month average of {money(s.average)} (+{money(s.increase)})</li>)}</ul></section> : null}
        <DrillTable title="Costs and expenses by account" rows={d.expenseAccounts} money={money} pct={pct} months={d.months} currency={cur} costs />
        <DrillTable title="Spend by vendor" rows={d.vendors} money={money} pct={pct} empty="QuickBooks didn't return an expenses-by-vendor report for this company." costs />
      </> : null}
      {tab === "benchmarks" ? <Benchmarks view={view} busy={busy} act={act} /> : null}
      {tab === "report" ? <ReportTab view={view} d={d} /> : null}
    </>}
  </main>;
}

function Overview({ d, money, pct }: { d: Data; money: (v: number | null | undefined) => string; pct: (v: number | null | undefined, s?: boolean) => string }) {
  const h = d.health, m = d.metrics, last = m[m.length - 1]!;
  const ttmGrowth = d.ttm && d.priorTtm && d.priorTtm.revenue ? (d.ttm.revenue - d.priorTtm.revenue) / Math.abs(d.priorTtm.revenue) : null;
  const tiles: { label: string; value: string; sub?: string; series: (number | null)[] }[] = [
    { label: "Revenue, trailing 12 months", value: money(d.ttm?.revenue ?? null), sub: ttmGrowth === null ? "needs 24 months for growth" : `${pct(ttmGrowth, true)} vs prior 12 months`, series: m.map(x => x.revenue) },
    { label: "Net income, trailing 12 months", value: money(d.ttm?.netIncome ?? null), sub: `Net margin ${pct(d.ttm?.netMarginPct ?? null)}`, series: m.map(x => x.netIncome) },
    { label: "Gross margin, trailing 12 months", value: pct(d.ttm?.grossMarginPct ?? null), sub: `Last month ${pct(last.grossMarginPct)}`, series: m.map(x => x.grossMarginPct) },
    { label: "Cash at month-end", value: money(last.cash), sub: last.cashChange === null ? undefined : `${last.cashChange >= 0 ? "+" : ""}${money(last.cashChange)} in ${ml(last.month)}`, series: m.map(x => x.cash) },
    { label: "Days sales outstanding", value: last.dsoDays === null ? "–" : `${last.dsoDays.toFixed(0)} days`, series: m.map(x => x.dsoDays) },
    { label: "Current ratio", value: last.currentRatio === null ? "–" : `${last.currentRatio.toFixed(2)}x`, sub: last.quickRatio === null ? undefined : `Quick ratio ${last.quickRatio.toFixed(2)}x`, series: m.map(x => x.currentRatio) },
  ];
  return <>
    <section className="an-health">
      <div className="pt-card an-score">
        <div className="an-score-label">Health score</div>
        <div className="an-score-value">{h.score ?? "–"}<span>/100</span></div>
        <div className={`an-grade an-grade-${(h.grade ?? "none").replace(" ", "-").toLowerCase()}`}>{h.grade ?? "Not enough data"}</div>
      </div>
      <div className="pt-card an-components">
        {h.components.map(c => <div key={c.key} className="an-comp" title={c.explain}>
          <div className="an-comp-head"><span>{c.label} <em>({c.weight}%)</em></span><strong>{c.value}</strong></div>
          <div className="an-bar" role="img" aria-label={`${c.label}: ${c.score === null ? "not scored" : `${Math.round(c.score * 100)} of 100`}`}><i style={{ width: `${c.score === null ? 0 : c.score * 100}%` }} /></div>
          <div className="an-comp-explain">{c.score === null ? "Not scored: not enough data. " : ""}{c.explain}</div>
        </div>)}
      </div>
    </section>
    <h2>Alerts</h2>
    {h.alerts.length ? <ul className="an-alerts">{h.alerts.map((a, i) => <li key={i} className={`an-alert an-${a.severity}`}>
      <span className="an-sev">{a.severity === "high" ? "⚠ High" : a.severity === "medium" ? "● Watch" : "ℹ Note"}</span>
      <div><strong>{a.title}</strong><p>{a.detail}</p></div></li>)}</ul> : <p className="co-copy">No alerts. Nothing unusual in the last 24 months by these checks.</p>}
    <h2>Key figures</h2>
    <div className="an-tiles">{tiles.map(t => <div className="pt-card an-tile" key={t.label}>
      <div className="an-tile-label">{t.label}</div><div className="an-tile-value">{t.value}</div>{t.sub ? <div className="an-tile-sub">{t.sub}</div> : null}
      <Sparkline values={t.series} label={`${t.label}, last 24 months`} /></div>)}</div>
  </>;
}

function Trends({ d, money, pct }: { d: Data; money: (v: number | null | undefined) => string; pct: (v: number | null | undefined, s?: boolean) => string }) {
  const m = d.metrics, labels = m.map(x => ml(x.month));
  const rows: { label: string; fmt: (v: number | null) => string; get: (x: Data["metrics"][number]) => number | null }[] = [
    { label: "Revenue", fmt: money, get: x => x.revenue }, { label: "Revenue growth vs same month last year", fmt: v => pct(v, true), get: x => x.revenueYoYPct },
    { label: "Gross margin", fmt: pct, get: x => x.grossMarginPct }, { label: "Operating margin", fmt: pct, get: x => x.operatingMarginPct },
    { label: "Net margin", fmt: pct, get: x => x.netMarginPct }, { label: "Operating expenses / revenue", fmt: pct, get: x => x.opexToRevenuePct },
    { label: "Net operating income", fmt: money, get: x => x.operatingIncome }, { label: "Net income", fmt: money, get: x => x.netIncome },
    { label: "Cash", fmt: money, get: x => x.cash }, { label: "Current ratio", fmt: v => (v === null ? "–" : `${v.toFixed(2)}x`), get: x => x.currentRatio },
    { label: "Quick ratio", fmt: v => (v === null ? "–" : `${v.toFixed(2)}x`), get: x => x.quickRatio },
    { label: "Days sales outstanding", fmt: v => (v === null ? "–" : v.toFixed(0)), get: x => x.dsoDays },
    { label: "Days payables outstanding", fmt: v => (v === null ? "–" : v.toFixed(0)), get: x => x.dpoDays },
    { label: "Days inventory outstanding", fmt: v => (v === null ? "–" : v.toFixed(0)), get: x => x.dioDays },
    { label: "Cash conversion cycle (days)", fmt: v => (v === null ? "–" : v.toFixed(0)), get: x => x.cccDays },
    { label: "Debt to equity", fmt: v => (v === null ? "–" : `${v.toFixed(2)}x`), get: x => x.debtToEquity },
  ];
  const chart = (title: string, series: { name: string; values: (number | null)[] }[], format: ValueFormat = "money", zeroLine = true) =>
    <LineChart title={title} labels={labels} currency={d.currency} series={series} format={format} zeroLine={zeroLine} />;
  const shown = rows.filter(r => m.some(x => r.get(x) !== null));
  return <>
    <div className="fpa-charts">
      {chart("Revenue and net income", [{ name: "Revenue", values: m.map(x => x.revenue) }, { name: "Net income", values: m.map(x => x.netIncome) }])}
      {chart("Margins", [{ name: "Gross", values: m.map(x => x.grossMarginPct) }, { name: "Operating", values: m.map(x => x.operatingMarginPct) }, { name: "Net", values: m.map(x => x.netMarginPct) }], "percent")}
      {chart("Cash at month-end", [{ name: "Cash", values: m.map(x => x.cash) }])}
      {chart("Collection and payment days", [{ name: "DSO", values: m.map(x => x.dsoDays) }, { name: "DPO", values: m.map(x => x.dpoDays) }], "days")}
    </div>
    <h2>Ratios by month</h2>
    <p className="fpa-muted">Days metrics use trailing 12-month activity (the latest 3 months annualized before 12 months exist). Ratios use month-end balances.</p>
    <div className="fpa-scroll"><table className="rp-table fpa-table fpa-frozen">
      <thead><tr><th className="fpa-stick">Metric</th>{m.map(x => <th key={x.month} className="num">{ml(x.month)}</th>)}</tr></thead>
      <tbody>{shown.map(r => <tr key={r.label}><th scope="row" className="fpa-stick">{r.label}</th>{m.map(x => <td key={x.month} className="num">{r.fmt(r.get(x))}</td>)}</tr>)}</tbody>
    </table></div>
  </>;
}

function DrillTable({ title, rows, money, pct, empty, months, currency, costs, concentration }: { title: string; rows: Drill | null; money: (v: number | null) => string;
  pct: (v: number | null | undefined, s?: boolean) => string; empty?: string; months?: string[]; currency?: string; costs?: boolean; concentration?: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  if (!rows) return <section><h2>{title}</h2><p className="fpa-muted">{empty}</p></section>;
  const shown = all ? rows : rows.slice(0, 15);
  const sel = rows.find(r => r.key === open);
  const top5 = rows.slice(0, 5).reduce((s, r) => s + (r.share ?? 0), 0);
  return <section>
    <div className="fpa-sub"><h2>{title}</h2>{concentration && rows.length ? <span className="fpa-muted">Top customer {pct(rows[0]!.share)} · top 5 {pct(top5)} of revenue</span> : null}</div>
    <p className="fpa-muted">Last 12 months vs the 12 months before.{months ? " Click an account for its 24-month history." : ""}{costs ? " For costs, a decrease is favorable." : ""}</p>
    <div className="fpa-scroll"><table className="rp-table fpa-table">
      <thead><tr><th>{months ? "Account" : "Name"}</th><th className="num">Last 12 months</th><th className="num">Prior 12 months</th><th className="num">Change</th><th className="num">Change %</th><th className="num">Share</th><th></th></tr></thead>
      <tbody>{shown.map(r => { const good = r.change === 0 ? null : costs ? r.change < 0 : r.change > 0;
        return <tr key={r.key} className={open === r.key ? "an-open" : ""}>
          <td>{months ? <button type="button" className="rp-linkbtn" onClick={() => setOpen(open === r.key ? null : r.key)} aria-expanded={open === r.key}>{r.name}</button> : r.name}</td>
          <td className="num">{money(r.last12)}</td><td className="num">{money(r.prior12)}</td>
          <td className={`num ${good === null ? "" : good ? "fpa-good" : "fpa-bad"}`}>{good === null ? "" : good ? "▲ " : "▼ "}{money(r.change)}</td>
          <td className="num">{pct(r.changePct, true)}</td>
          <td className="num"><span className="an-share" style={{ ["--w" as string]: `${Math.round((r.share ?? 0) * 100)}%` }}>{pct(r.share)}</span></td><td></td></tr>; })}</tbody>
    </table></div>
    {rows.length > 15 ? <button type="button" className="rp-linkbtn" onClick={() => setAll(!all)}>{all ? "Show top 15" : `Show all ${rows.length}`}</button> : null}
    {sel?.series && months && currency ? <div style={{ marginTop: 10 }}><LineChart title={`${sel.name}, last 24 months`} labels={months.map(ml)} currency={currency} series={[{ name: sel.name, values: sel.series }]} /></div> : null}
  </section>;
}

function Benchmarks({ view, busy, act }: { view: AnalyticsView; busy: string | null; act: (b: Record<string, unknown>, l: string) => Promise<boolean> }) {
  const meta = view.metricsMeta, rows = view.data?.benchmarks ?? [];
  const current = view.benchmarkSets.find(s => s.id === view.benchmarkSetId) ?? null;
  const [editing, setEditing] = useState<null | { id?: string; name: string; source: string; metrics: Record<string, { lower: string; median: string; upper: string }> }>(null);
  const keys = Object.keys(meta) as BenchmarkKey[];
  const isPct = (k: BenchmarkKey) => meta[k].unit === "percent";
  const show = (k: BenchmarkKey, v: number | null) => (v === null ? "–" : isPct(k) ? `${(v * 100).toFixed(1)}%` : meta[k].unit === "days" ? `${v.toFixed(0)} days` : `${v.toFixed(2)}x`);
  const startEdit = (set: typeof current) => setEditing({ id: set?.id, name: set?.name ?? "", source: set?.source ?? "",
    metrics: Object.fromEntries(keys.map(k => { const m = set?.metrics[k]; const f = (v: number | null | undefined) => (v === null || v === undefined ? "" : String(isPct(k) ? Math.round(v * 1000) / 10 : v));
      return [k, { lower: f(m?.lower), median: f(m?.median), upper: f(m?.upper) }]; })) });
  async function save() {
    if (!editing) return;
    const metrics: Record<string, { lower: number | null; median: number; upper: number | null }> = {};
    for (const k of keys) {
      const e = editing.metrics[k]!, n = (s: string) => (s.trim() === "" ? null : Number(s) / (isPct(k) ? 100 : 1));
      if (e.median.trim() === "") continue;
      metrics[k] = { lower: n(e.lower), median: n(e.median)!, upper: n(e.upper) };
    }
    if (await act({ action: "saveSet", ...(editing.id ? { id: editing.id } : {}), name: editing.name, source: editing.source, metrics }, "bench")) setEditing(null);
  }
  return <section>
    <h2>Benchmarks</h2>
    <p className="co-copy">Compare this company with industry peers. Benchmark sets hold figures you enter from your own source (for example RMA Annual Statement Studies) and can be reused for every client in that industry.</p>
    <div className="rp-form">
      <label className="rp-field">Benchmark set for {view.company.name}
        <select value={view.benchmarkSetId ?? ""} disabled={!view.canEdit || !!busy} onChange={(e) => act({ action: "assignSet", id: e.target.value || null }, "bench")}>
          <option value="">None</option>{view.benchmarkSets.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
      {view.canEdit ? <><button type="button" className="co-btn co-btn-sm co-btn-quiet" onClick={() => startEdit(null)}>New benchmark set</button>
        {current ? <button type="button" className="co-btn co-btn-sm co-btn-quiet" onClick={() => startEdit(current)}>Edit “{current.name}”</button> : null}</> : null}
    </div>
    {current ? <>
      <p className="fpa-muted">Source: {current.source || "not recorded"}. “Typical” means between the lower and upper figures (or at the median if only a median was entered).</p>
      <table className="rp-table fpa-table"><thead><tr><th>Metric</th><th className="num">{view.company.name}</th><th className="num">Peer lower</th><th className="num">Peer median</th><th className="num">Peer upper</th><th>Position</th></tr></thead>
        <tbody>{rows.map(r => <tr key={r.key}><td>{r.label}</td><td className="num">{show(r.key, r.client)}</td><td className="num">{show(r.key, r.lower)}</td><td className="num">{show(r.key, r.median)}</td><td className="num">{show(r.key, r.upper)}</td>
          <td className={r.position === "better" ? "fpa-good" : r.position === "worse" ? "fpa-bad" : ""}>{r.position === "better" ? "▲ Better than peers" : r.position === "worse" ? "▼ Weaker than peers" : r.position === "typical" ? "● Typical" : "No data"}</td></tr>)}</tbody></table>
      <p className="fpa-muted">Client figures: margins and growth over the trailing 12 months; ratios and days at the last month-end.</p>
    </> : <p className="fpa-muted">No benchmark set assigned.</p>}
    {editing ? <div className="pt-card an-bench-edit">
      <h3>{editing.id ? "Edit benchmark set" : "New benchmark set"}</h3>
      <div className="rp-form">
        <label className="rp-field">Name (e.g. industry and size)<input value={editing.name} maxLength={120} onChange={(e) => setEditing({ ...editing, name: e.target.value })} placeholder="Restaurants, $1–5M revenue" /></label>
        <label className="rp-field">Source<input value={editing.source} maxLength={300} onChange={(e) => setEditing({ ...editing, source: e.target.value })} placeholder="RMA Annual Statement Studies 2025, NAICS 722511" /></label>
      </div>
      <table className="rp-table fpa-table"><thead><tr><th>Metric</th><th>Lower quartile</th><th>Median</th><th>Upper quartile</th></tr></thead>
        <tbody>{keys.map(k => <tr key={k}><td>{meta[k].label} <span className="fpa-muted">({isPct(k) ? "%" : meta[k].unit === "days" ? "days" : "x"})</span></td>
          {(["lower", "median", "upper"] as const).map(f => <td key={f}><input type="number" step="any" className="an-num" value={editing.metrics[k]![f]} aria-label={`${meta[k].label} ${f}`}
            onChange={(e) => setEditing({ ...editing, metrics: { ...editing.metrics, [k]: { ...editing.metrics[k]!, [f]: e.target.value } } })} /></td>)}</tr>)}</tbody></table>
      <p className="fpa-muted">Leave a metric's median blank to skip it. Enter percentages as numbers, e.g. 35 for 35%.</p>
      <div className="fpa-row"><button type="button" className="co-btn co-btn-sm" disabled={!!busy || !editing.name.trim()} onClick={save}>{busy === "bench" ? "Saving…" : "Save benchmark set"}</button>
        <button type="button" className="co-btn co-btn-sm co-btn-quiet" onClick={() => setEditing(null)}>Cancel</button>
        {editing.id ? <button type="button" className="co-btn co-btn-sm co-btn-quiet" onClick={async () => { if (window.confirm("Delete this benchmark set for every company using it?")) { await act({ action: "deleteSet", id: editing.id }, "bench"); setEditing(null); } }}>Delete set</button> : null}</div>
    </div> : null}
  </section>;
}

type Draft = { summary: string; narrative: Record<string, string>; excluded: number[] };
function ReportTab({ view, d }: { view: AnalyticsView; d: Data }) {
  const storeKey = `cfo-analytics-report:${view.company.id}:${d.lastClosedMonth}`;
  const fresh = (): Draft => ({ summary: "", narrative: Object.fromEntries(d.narrative.map(n => [n.key, n.text])), excluded: [] });
  const [draft, setDraft] = useState<Draft>(fresh);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Drafts are kept in this browser only (per company and month) so you can come back to them.
  useEffect(() => {
    try { const raw = window.localStorage.getItem(storeKey); if (raw) { const v = JSON.parse(raw) as Draft; if (v && typeof v.summary === "string" && v.narrative) setDraft({ ...fresh(), ...v }); } } catch { /* storage unavailable */ }
    setLoaded(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeKey]);
  useEffect(() => { if (!loaded) return; try { window.localStorage.setItem(storeKey, JSON.stringify(draft)); } catch { /* storage unavailable */ } }, [draft, loaded, storeKey]);
  const alerts = d.health.alerts;
  async function download() {
    setBusy(true); setError(null);
    try {
      const res = await fetch(`/api/companies/${encodeURIComponent(view.company.id)}/analytics/pdf`, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ summary: draft.summary, alerts: alerts.map((_, i) => i).filter(i => !draft.excluded.includes(i)),
          narrative: d.narrative.map(n => ({ key: n.key, text: draft.narrative[n.key] ?? "" })) }) });
      if (!res.ok) { const j = await res.json().catch(() => null) as { error?: string } | null; setError(j?.error ?? `The PDF could not be created (${res.status}).`); return; }
      const blob = await res.blob();
      const name = /filename\*=UTF-8''([^;]+)/.exec(res.headers.get("content-disposition") ?? "")?.[1];
      const url = URL.createObjectURL(blob), a = document.createElement("a");
      a.href = url; a.download = name ? decodeURIComponent(name) : "Executive analytics.pdf"; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch { setError("The PDF could not be created. Please try again."); }
    finally { setBusy(false); }
  }
  return <section className="an-report">
    <p className="co-copy">A branded PDF for {view.company.name}: executive summary, health score, key figures, month and year-to-date results with the narrative below, alerts, trends, ratios, and revenue and expense detail. Benchmarks are not included. Download it and email it to your client.</p>
    <label className="rp-field an-wide">Executive summary (page 1; leave blank to skip)
      <textarea rows={5} maxLength={6000} value={draft.summary} onChange={(e) => setDraft({ ...draft, summary: e.target.value })} placeholder="Two or three sentences on the month: what went well, what needs attention, and what you recommend." /></label>
    <div className="fpa-sub"><h2>Results narrative</h2>
      <button type="button" className="co-btn co-btn-sm co-btn-quiet" onClick={() => { if (window.confirm("Replace the narrative with a fresh draft from the figures? Your edits to it will be lost.")) setDraft({ ...draft, narrative: fresh().narrative }); }}>Redraft from figures</button></div>
    <p className="fpa-muted">Drafted from QuickBooks: {ml(d.lastClosedMonth)} vs the same month last year, and year to date vs the same months last year. Edit freely; clear a box to leave that section out. Your edits are saved in this browser.</p>
    {d.narrative.map(n => <label key={n.key} className="rp-field an-wide">{n.title}
      <textarea rows={4} maxLength={4000} value={draft.narrative[n.key] ?? ""} onChange={(e) => setDraft({ ...draft, narrative: { ...draft.narrative, [n.key]: e.target.value } })} /></label>)}
    <h2>Alerts to include</h2>
    {alerts.length ? <ul className="an-pick">{alerts.map((a, i) => <li key={i}><label><input type="checkbox" checked={!draft.excluded.includes(i)}
      onChange={(e) => setDraft({ ...draft, excluded: e.target.checked ? draft.excluded.filter(x => x !== i) : [...draft.excluded, i] })} /> <strong>{a.title}</strong> <span className="fpa-muted">{a.detail}</span></label></li>)}</ul>
      : <p className="fpa-muted">No alerts this period.</p>}
    {error ? <div className="co-notice is-error" role="alert">{error}</div> : null}
    <div className="fpa-row"><button type="button" className="co-btn" disabled={busy} onClick={download}>{busy ? "Creating PDF…" : "Download PDF"}</button>
      <span className="fpa-muted">Uses the analytics as of {view.refreshedAt ? new Date(view.refreshedAt).toLocaleString() : "the last refresh"}. Refresh first if the books changed.</span></div>
  </section>;
}
