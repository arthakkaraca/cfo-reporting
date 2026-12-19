"use client";
import { useEffect, useRef, useState } from "react";
import type { FinancialView, PeriodKey } from "@/lib/financial/types";
import { periodKeys } from "@/lib/financial/types";
import "./management-pl.css";

const labels: Record<PeriodKey, string> = { current: "Current month", priorMonth: "Prior month", priorYear: "Prior year", ytd: "Year to date" };
const monthNames = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// Exact decimal string grouping; never converts to Number.
function fmt(v: string | null | undefined, pct = false): string {
  if (v === null || v === undefined) return "n/a";
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(v.trim());
  if (!m) return v;
  const int = m[2].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${m[1]}${int}${m[3] !== undefined ? `.${m[3]}` : ""}${pct ? "%" : ""}`;
}
const isZero = (v: string) => /^-?0+(\.0+)?$/.test(v.trim());
function when(v: string) { const d = new Date(v); return Number.isNaN(d.getTime()) ? v : d.toISOString().replace("T", " ").slice(0, 16) + " UTC"; }

export default function ManagementPL({ initialData }: { initialData: FinancialView }) {
  const [view, setView] = useState<FinancialView>(initialData);
  const [month, setMonth] = useState(initialData.month);
  const [loading, setLoading] = useState<"load" | "refresh" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ctl = useRef<AbortController | null>(null);
  const seq = useRef(0);
  const base = `/api/companies/${encodeURIComponent(initialData.company.id)}/financials`;
  useEffect(() => () => ctl.current?.abort(), []);

  async function run(m: string, refresh: boolean) {
    ctl.current?.abort();
    const c = new AbortController(); ctl.current = c;
    const id = ++seq.current;
    setLoading(refresh ? "refresh" : "load"); setError(null);
    try {
      const res = await fetch(refresh ? base : `${base}?month=${encodeURIComponent(m)}`, {
        method: refresh ? "POST" : "GET", credentials: "include", signal: c.signal,
        headers: refresh ? { "Content-Type": "application/json" } : undefined,
        body: refresh ? JSON.stringify({ month: m }) : undefined,
      });
      let body: unknown = null;
      try { body = await res.json(); } catch { /* non-JSON */ }
      if (id !== seq.current) return;
      if (!res.ok) {
        const o = body as { error?: unknown; message?: unknown } | null;
        const msg = [o?.message, o?.error].find((x) => typeof x === "string") as string | undefined;
        throw new Error(msg ? msg.replace(/[<>]/g, "").slice(0, 240) : `Request failed (${res.status}).`);
      }
      setView(body as FinancialView);
      setMonth((body as FinancialView).month ?? m);
      const url = new URL(window.location.href);
      url.searchParams.set("month", (body as FinancialView).month ?? m);
      window.history.replaceState(null, "", url);
      setLoading(null);
    } catch (e) {
      if (c.signal.aborted || id !== seq.current) return;
      setError(e instanceof Error ? e.message : "Request failed.");
      setLoading(null);
    }
  }
  function changeMonth(m: string) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) return;
    setMonth(m); run(m, false);
  }

  const { snapshot, periods } = view;
  const busy = loading !== null;
  return <main className="co-body mpl" aria-busy={busy}>
    <div className="co-eyebrow">Workspace / {view.company.name} / Management P&amp;L</div>
    <h1>Management P&amp;L</h1>
    <p className="co-copy">Verify actual QuickBooks figures first, then review management classifications. Figures come from a stored snapshot.{view.templateName ? ` Template: ${view.templateName}.` : ""}</p>

    <section className="mpl-bar" aria-label="Report controls">
      <label className="mpl-field">Month
        <input type="month" min="1900-01" max="2199-12" value={month} onChange={(e) => changeMonth(e.target.value)} disabled={loading === "refresh"} data-testid="input-month" />
      </label>
      {view.canRefresh
        ? <button type="button" className="co-btn" disabled={busy || !view.connected} onClick={() => run(month, true)} data-testid="button-refresh">{loading === "refresh" ? "Refreshing from QuickBooks..." : "Refresh from QuickBooks"}</button>
        : <span className="mpl-note" data-testid="text-readonly">Read-only access. Only owners and admins can refresh.</span>}
      {!view.connected ? <span className="mpl-note">QuickBooks is not connected for this company.</span> : null}
      <span className="mpl-status" role="status" aria-live="polite">{loading === "load" ? `Loading ${month}...` : loading === "refresh" ? "Refreshing..." : ""}</span>
    </section>

    {error ? <div className="mpl-error" role="alert">
      <span>{error}{snapshot ? " Showing the last successfully loaded view." : ""}</span>
      <button type="button" className="co-btn co-btn-sm" onClick={() => run(month, false)}>Retry</button>
    </div> : null}

    {view.month !== month ? <p role="status">The figures below are for {view.month}, not the requested {month}. They remain visible until that month loads successfully.</p> : null}

    {!snapshot || !periods ? <section className="mpl-empty" data-testid="status-not-fetched">
      <h2>Not fetched for {view.month}</h2>
      <p>No QuickBooks snapshot is stored for this month. This is not a zero result; no figures are shown.{view.canRefresh ? " Use Refresh from QuickBooks to fetch." : " Ask an owner or admin to refresh."}</p>
    </section> : <>
      <section className="mpl-basis" aria-label="Snapshot basis">
        <dl>
          <div><dt>Accounting basis</dt><dd data-testid="text-basis">{snapshot.basis}</dd></div>
          <div><dt>Currency</dt><dd>{snapshot.currency}</dd></div>
          <div><dt>Fiscal year starts</dt><dd>{monthNames[snapshot.fiscalYearStartMonth - 1] ?? snapshot.fiscalYearStartMonth}</dd></div>
          <div><dt>Fetched</dt><dd>{when(snapshot.fetchedAt)}</dd></div>
          <div><dt>Report month</dt><dd>{view.month}</dd></div>
        </dl>
      </section>

      <div className={`mpl-views${busy ? " is-stale" : ""}`}>
      <section aria-labelledby="mpl-h-periods"><h2 id="mpl-h-periods">Date ranges</h2>
        <div className="mpl-scroll"><table className="mpl-table"><thead><tr><th scope="col">Period</th><th scope="col">Start</th><th scope="col">End</th></tr></thead>
          <tbody>{periodKeys.map((k) => <tr key={k}><th scope="row">{labels[k]}</th><td>{periods[k].start}</td><td>{periods[k].end}</td></tr>)}</tbody></table></div>
      </section>

      <section aria-labelledby="mpl-h-diag"><h2 id="mpl-h-diag">Actual QBO accounts (verify first)</h2>
        <p className="mpl-sub">Amounts in {snapshot.currency}, {snapshot.basis.toLowerCase()} basis, as returned by QuickBooks.</p>
        {view.accounts.length === 0 ? <p className="mpl-note">No accounts in this snapshot.</p> :
        <div className="mpl-scroll" tabIndex={0} role="region" aria-label="QBO account diagnostics"><table className="mpl-table mpl-wide">
          <thead><tr><th scope="col">QBO Account</th><th scope="col">QBO Type</th>{periodKeys.map((k) => <th scope="col" key={k} className="num">{labels[k]}</th>)}<th scope="col">Reporting Mapping</th><th scope="col">Issues</th></tr></thead>
          <tbody>{view.accounts.map((a) => <tr key={a.qboAccountId} className={a.issue || !a.mapping ? "mpl-flag" : undefined}>
            <th scope="row"><span className="mpl-name">{a.name}</span><span className="mpl-id">ID {a.qboAccountId}</span>
              {!a.active && a.accountId ? <span className="mpl-tag">Inactive account</span> : null}{!a.sourcePresent && a.accountId ? <span className="mpl-tag">Missing from last account sync</span> : null}{!a.accountId ? <span className="mpl-tag">Unsynchronized</span> : null}</th>
            <td>{a.accountType}{a.accountSubType ? <span className="mpl-id">{a.accountSubType}</span> : null}</td>
            {periodKeys.map((k) => <td key={k} className="num">{fmt(a.values[k])}{a.categories[k] ? <span className="mpl-id">{a.categories[k]}</span> : null}</td>)}
            <td>{a.mapping ?? <span className="mpl-warn">Unmapped</span>}{a.reportLineId ? <span className="mpl-id">Line {a.reportLineId}</span> : null}</td>
            <td>{a.issue ?? "None"}</td></tr>)}</tbody></table></div>}
      </section>

      <section aria-labelledby="mpl-h-mgmt"><h2 id="mpl-h-mgmt">Management report</h2>
        {view.sections.length === 0 ? <p className="mpl-note">No management template sections.</p> :
        <div className="mpl-scroll" tabIndex={0} role="region" aria-label="Management report"><table className="mpl-table">
          <thead><tr><th scope="col">Line</th>{periodKeys.map((k) => <th scope="col" key={k} className="num">{labels[k]}</th>)}</tr></thead>
          {view.sections.map((s) => <tbody key={s.id}>
            <tr className="mpl-section"><th scope="colgroup" colSpan={5}>{s.name}</th></tr>
            {s.rows.map((r) => <tr key={r.id} className={`mpl-${r.kind.toLowerCase()}`}><th scope="row">{r.name}</th>
              {periodKeys.map((k) => <td key={k} className="num">{fmt(r.values[k], r.percentage)}</td>)}</tr>)}
          </tbody>)}
        </table></div>}
      </section>

      <section aria-labelledby="mpl-h-unm" className="mpl-unmapped"><h2 id="mpl-h-unm">Unmapped activity</h2>
        <p className="mpl-sub">Excluded from the management report above. Shown separately for every period.</p>
        <div className="mpl-scroll"><table className="mpl-table"><thead><tr><th scope="col">Period</th><th scope="col" className="num">Accounts</th><th scope="col" className="num">Net amount</th><th scope="col" className="num">Absolute amount</th></tr></thead>
          <tbody>{periodKeys.map((k) => <tr key={k}><th scope="row">{labels[k]}</th><td className="num">{view.unmapped[k].count}</td><td className="num">{fmt(view.unmapped[k].netAmount)}</td><td className="num">{fmt(view.unmapped[k].absoluteAmount)}</td></tr>)}</tbody></table></div>
      </section>

      <section aria-labelledby="mpl-h-rec"><h2 id="mpl-h-rec">Reconciliation</h2>
        {!view.reconciliation ? <p className="mpl-note">Reconciliation is unavailable for this view.</p> :
        <div className="mpl-recs">{periodKeys.map((k) => { const r = view.reconciliation![k]; const ok = r.noReportData || (r.reconciled && r.difference !== null && isZero(r.difference)); return <article key={k} className={`mpl-rec ${ok ? "is-ok" : "is-bad"}`}>
          <header><h3>{labels[k]}</h3><span className="mpl-badge" data-testid={`status-reconciled-${k}`}>{r.noReportData ? "No activity" : ok ? "Reconciled" : "Not reconciled"}</span></header>
          <dl>
            <div><dt>QBO Net Income</dt><dd>{r.qboNetIncome === null ? "Not supplied" : fmt(r.qboNetIncome)}</dd></div>
            <div><dt>Source net income (before classification)</dt><dd>{fmt(r.sourceNetIncome)}</dd></div>
            <div><dt>Difference</dt><dd>{r.difference === null ? "Not applicable — no native total" : r.difference}</dd></div>
            <div><dt>Mapped contribution</dt><dd>{fmt(r.mappedNetIncome)}</dd></div>
            <div><dt>Unmapped contribution</dt><dd>{fmt(r.unmappedNetIncome)}</dd></div>
          </dl>
          <details><summary>Source totals</summary>
            {Object.keys(r.sourceTotals).length === 0 ? <p className="mpl-note">None supplied.</p> : <table className="mpl-table"><tbody>{Object.entries(r.sourceTotals).map(([n, v]) => <tr key={n}><th scope="row">{n}</th><td className="num">{fmt(v)}</td></tr>)}</tbody></table>}
          </details></article>; })}</div>}
      </section>
      </div>
    </>}

    {view.limitations.length ? <section className="mpl-limits" aria-labelledby="mpl-h-lim"><h2 id="mpl-h-lim">Limitations</h2>
      <ul>{view.limitations.map((l, i) => <li key={i}>{l}</li>)}</ul></section> : null}
  </main>;
}
