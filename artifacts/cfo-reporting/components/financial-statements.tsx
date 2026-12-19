"use client";
import { useCallback, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { MonthlyBasis, MonthlyLine, MonthlyStatementType, MonthlyView } from "@/lib/financial/monthly-types";
import { exactMoney as money, exactDifference as diff } from "@/lib/financial/monthly-money";
import "./financial-statements.css";

type Selection = { month: string; basis: MonthlyBasis; type: MonthlyStatementType; snapshotId: string | null };
type Notice = { tone: "error" | "uncertain" | "ok" | "info"; text: string } | null;

const TYPE_LABEL: Record<MonthlyStatementType, string> = { PROFIT_AND_LOSS: "Profit and Loss", BALANCE_SHEET: "Balance Sheet" };
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

function when(iso: string | null | undefined) {
  if (!iso) return "\u2014";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
}
function monthLabel(m: string) {
  const [y, mo] = m.split("-").map(Number);
  return new Date(Date.UTC(y!, mo! - 1, 1)).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}
function newKey() {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID()
    : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => (Number(c) ^ (Math.random() * 16) >> (Number(c) / 4)).toString(16));
}

export default function FinancialStatements({ initialView, example = false, exampleViews }: {
  initialView: MonthlyView; example?: boolean; exampleViews?: Partial<Record<MonthlyStatementType, MonthlyView>>;
}) {
  const router = useRouter();
  const [view, setView] = useState<MonthlyView>(initialView);
  const [sel, setSel] = useState<Selection>({ month: initialView.month, basis: initialView.basis, type: initialView.type, snapshotId: initialView.snapshot?.id ?? null });
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const [showControls, setShowControls] = useState(true);
  const seq = useRef(0);
  const requestKey = useRef<string | null>(null);
  const companyId = view.company.id;
  const base = `/api/companies/${encodeURIComponent(companyId)}/statements`;

  // Saved-view read only. Never calls QuickBooks; never POSTs.
  const load = useCallback(async (next: Selection, opts?: { keepNotice?: boolean }) => {
    if (example) return;
    const id = ++seq.current;
    setLoading(true);
    if (!opts?.keepNotice) setNotice(null);
    const q = new URLSearchParams({ month: next.month, basis: next.basis, type: next.type });
    if (next.snapshotId) q.set("snapshotId", next.snapshotId);
    try {
      const res = await fetch(`${base}?${q}`, { credentials: "include", cache: "no-store" });
      const body = await res.json().catch(() => null);
      if (id !== seq.current) return;
      if (!res.ok) { setNotice({ tone: "error", text: body?.error ?? "The saved statement could not be loaded. The last usable report is still shown." }); return; }
      setView(body as MonthlyView);
    } catch {
      if (id === seq.current) setNotice({ tone: "error", text: "Network error while reading the saved statement. The last usable report is still shown." });
    } finally { if (id === seq.current) setLoading(false); }
  }, [base, example]);

  const choose = (patch: Partial<Selection>) => {
    const next = { ...sel, snapshotId: null, ...patch };
    if (!MONTH_RE.test(next.month)) return;
    if (next.month !== sel.month || next.basis !== sel.basis || next.type !== sel.type) requestKey.current = null;
    setSel(next);
    if (example) {
      const sample = exampleViews?.[next.type] ?? initialView;
      setView(sample);
      setSel({ month: sample.month, basis: sample.basis, type: sample.type, snapshotId: sample.snapshot?.id ?? null });
      return;
    }
    const q = new URLSearchParams({ month: next.month, basis: next.basis, type: next.type });
    if (next.snapshotId) q.set("snapshotId", next.snapshotId);
    router.replace(`/companies/${encodeURIComponent(companyId)}/financial-statements?${q}`, { scroll: false });
    void load(next);
  };

  const matchesSel = view.month === sel.month && view.basis === sel.basis && view.type === sel.type;
  const syncBlocked = example ? "Sample data. Synchronization is disabled on this page."
    : !view.connected ? "This company is not connected to QuickBooks."
    : !view.liveEnabled ? "Live QuickBooks synchronization is not approved for this environment."
    : !view.canRefresh ? "Only owners and admins can synchronize statements."
    : null;

  const submit = async (jobId?: string) => {
    if (example || syncBlocked || syncing) return;
    if (!requestKey.current || jobId) requestKey.current = requestKey.current && !jobId ? requestKey.current : newKey();
    const key = requestKey.current;
    setSyncing(true);
    setNotice({ tone: "info", text: jobId ? "Retrying the failed synchronization job..." : "Requesting statement from QuickBooks..." });
    try {
      const res = await fetch(base, {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ month: sel.month, basis: sel.basis, type: sel.type, requestKey: key, ...(jobId ? { jobId } : {}) }),
      });
      const body = await res.json().catch(() => null);
      if (res.ok) {
        requestKey.current = null;
        setView(body as MonthlyView);
        setSel((s) => ({ ...s, snapshotId: (body as MonthlyView).snapshot?.id ?? null }));
        setNotice({ tone: "ok", text: "Synchronization request recorded. Showing the latest saved status." });
        return;
      }
      if (res.status === 503 && body?.code === "COMMIT_OUTCOME_UNKNOWN") {
        // Keep requestKey so a deliberate re-submit is deduplicated server-side. Read saved status only.
        setNotice({ tone: "uncertain", text: "The outcome of this request is uncertain. It may or may not have been recorded. Saved status has been re-read below; review it before deciding to synchronize again." });
        await load({ ...sel, snapshotId: null }, { keepNotice: true });
        return;
      }
      requestKey.current = null;
      setNotice({ tone: "error", text: `${body?.error ?? "Synchronization failed."}${body?.code ? ` (${body.code})` : ""} The last usable report is still shown.` });
      await load({ ...sel, snapshotId: null }, { keepNotice: true });
    } catch {
      setNotice({ tone: "uncertain", text: "The connection dropped before a response arrived, so the outcome is uncertain. Nothing will be resubmitted automatically. Use Read saved status to check." });
    } finally { setSyncing(false); }
  };

  const currency = view.snapshot?.currency ?? "USD";
  const { sections, controls, systems } = useMemo(() => {
    const sections = new Map<string, MonthlyLine[]>();
    const controls: MonthlyLine[] = [], systems: MonthlyLine[] = [];
    for (const l of view.lines) {
      if (l.kind === "CONTROL") { controls.push(l); continue; }
      const k = l.section ?? "Unsectioned";
      sections.set(k, [...(sections.get(k) ?? []), l]);
    }
    systems.push(...controls.map(l => ({ ...l, amount: l.reportedAmount })));
    return { sections: [...sections.entries()], controls, systems };
  }, [view.lines]);
  const failing = controls.filter((c) => diff(c.reportedAmount, c.calculatedAmount) !== "0");
  const latestJob = view.jobs[0];

  return <main className={`fs${example ? " fs-is-example" : ""}`}>
    {example && <div className="fs-sample" role="note" data-testid="banner-sample">
      <strong>Development sample</strong> Synthetic figures for UI review only. Not live data. Not connected to any company. Synchronization is disabled.
    </div>}
    <header className="fs-head">
      <div>
        <p className="fs-eyebrow">Reporting / Financial Statements</p>
        <h1 data-testid="text-statement-title">{TYPE_LABEL[view.type]}<span>{view.company.name}</span></h1>
        <p className="fs-period">{monthLabel(view.month)} &middot; {view.basis} basis{view.snapshot ? <> &middot; revision {view.snapshot.revision}</> : null}</p>
      </div>
      <div className="fs-sync">
        <button type="button" className="fs-btn fs-btn-primary" data-testid="button-sync" disabled={!!syncBlocked || syncing || loading} onClick={() => void submit()}>
          {syncing ? "Synchronizing..." : "Synchronize from QuickBooks"}
        </button>
        <span className="fs-hint" data-testid="text-sync-state">{syncBlocked ?? "Manual only. Requests are never sent automatically."}</span>
      </div>
    </header>

    <section className="fs-controls" aria-label="Statement selection">
      <div className="fs-seg" role="radiogroup" aria-label="Statement">
        {(Object.keys(TYPE_LABEL) as MonthlyStatementType[]).map((t) =>
          <button key={t} type="button" role="radio" disabled={syncing} aria-checked={sel.type === t} className={sel.type === t ? "is-on" : ""} data-testid={`toggle-type-${t}`} onClick={() => sel.type !== t && choose({ type: t })}>{TYPE_LABEL[t]}</button>)}
      </div>
      <div className="fs-seg" role="radiogroup" aria-label="Basis">
        {(["Accrual", "Cash"] as MonthlyBasis[]).map((b) =>
          <button key={b} type="button" role="radio" disabled={example || syncing} aria-checked={sel.basis === b} className={sel.basis === b ? "is-on" : ""} data-testid={`toggle-basis-${b}`} onClick={() => sel.basis !== b && choose({ basis: b })}>{b}</button>)}
      </div>
      <label className="fs-field">Month
        <input type="month" value={sel.month} disabled={example || syncing} data-testid="input-month" onChange={(e) => MONTH_RE.test(e.target.value) && choose({ month: e.target.value })} />
      </label>
      <label className="fs-field">Revision
        <select data-testid="select-snapshot" value={sel.snapshotId ?? view.snapshot?.id ?? ""} disabled={example || syncing || !view.history.length || !matchesSel}
          onChange={(e) => choose({ snapshotId: e.target.value || null })}>
          {!view.history.length && <option value="">No saved revisions</option>}
          {view.history.map((h, i) => <option key={h.id} value={h.id}>{i === 0 ? "Latest" : "Earlier capture"} &middot; {when(h.capturedAt)}</option>)}
        </select>
      </label>
      {loading && <span className="fs-loading" data-testid="status-loading">Reading saved view</span>}
    </section>

    {notice && <div className={`fs-notice fs-notice-${notice.tone}`} role={notice.tone === "error" || notice.tone === "uncertain" ? "alert" : "status"} data-testid="status-notice">
      <span>{notice.text}</span>
      {(notice.tone === "uncertain" || notice.tone === "error") && !example && <button type="button" className="fs-btn" data-testid="button-read-status" disabled={loading} onClick={() => void load({ ...sel, snapshotId: null }, { keepNotice: true })}>Read saved status</button>}
      <button type="button" className="fs-x" aria-label="Dismiss" data-testid="button-dismiss-notice" onClick={() => setNotice(null)}>Dismiss</button>
    </div>}

    {view.jobs.length > 0 && <section className="fs-jobs" aria-label="Synchronization jobs">
      <h2>Synchronization</h2>
      <ol>{view.jobs.map((j) => <li key={j.id} className={`fs-job fs-job-${j.status.toLowerCase()}`} data-testid={`row-job-${j.id}`}>
        <span className="fs-job-dot" aria-hidden="true" />
        <strong>{j.status.replace(/_/g, " ").toLowerCase()}</strong>
        <span>Attempt {j.attempt}</span>
        {j.errorCode && <code>{j.errorCode}</code>}
        <span className="fs-muted">available {when(j.availableAt)}</span>
        {j.canRetry && <button type="button" className="fs-btn fs-btn-sm" data-testid={`button-retry-${j.id}`} disabled={!!syncBlocked || syncing} onClick={() => void submit(j.id)}>Retry job</button>}
      </li>)}</ol>
      {latestJob && /fail|error/i.test(latestJob.status) && view.snapshot && <p className="fs-muted">The last usable report below is retained until a synchronization succeeds.</p>}
    </section>}

    <div className={`fs-body${loading ? " is-stale" : ""}`}>
      {!view.snapshot ? <section className="fs-empty" data-testid="state-empty">
        <div className="fs-empty-rule" aria-hidden="true" />
        <h2>No saved {TYPE_LABEL[view.type]} for {monthLabel(view.month)} on a {view.basis.toLowerCase()} basis</h2>
        <p>Nothing has been captured for this selection yet. {syncBlocked ? syncBlocked : "Use Synchronize from QuickBooks when you are ready; nothing is fetched automatically."}</p>
      </section> : <>
        <dl className="fs-meta" data-testid="panel-snapshot">
          <div><dt>Period</dt><dd>{view.snapshot.periodStart ?? "Inception"} to {view.snapshot.periodEnd}</dd></div>
          <div><dt>Captured</dt><dd>{when(view.snapshot.capturedAt)}</dd></div>
          <div><dt>QuickBooks generated</dt><dd>{when(view.snapshot.sourceGeneratedAt)}</dd></div>
          <div><dt>Currency</dt><dd>{view.snapshot.currency}</dd></div>
          <div><dt>Checks</dt><dd className={failing.length ? "fs-bad" : "fs-good"} data-testid="text-check-summary">{controls.length ? failing.length ? `${failing.length} of ${controls.length} off` : `${controls.length} of ${controls.length} tie` : "None reported"}</dd></div>
        </dl>

        <div className="fs-grid">
          <section className="fs-sheet" aria-label="Statement lines">
            <table className="fs-table">
              <thead><tr><th>Account</th><th>Reporting line</th><th className="num">Amount</th></tr></thead>
              {sections.map(([name, lines]) => <tbody key={name}>
                <tr className="fs-sec"><th colSpan={3}>{name}</th></tr>
                {lines.map((l) => <tr key={l.key} data-testid={`row-line-${l.key}`}>
                  <td>{l.name}</td>
                  <td>{l.mappingLine ? <span className="fs-map">{l.mappingLine}</span> : <span className="fs-unmapped">{l.kind === "SYSTEM" ? "QBO system" : "Unmapped"}</span>}</td>
                  <td className="num">{money(l.amount, currency)}</td>
                </tr>)}
              </tbody>)}
              {systems.length > 0 && <tbody className="fs-totals">{systems.map((l) => <tr key={l.key} data-testid={`row-total-${l.key}`}>
                <th colSpan={2}>{l.name}</th><td className="num">{money(l.amount, currency)}</td></tr>)}</tbody>}
            </table>
          </section>

          <aside className="fs-rec" aria-label="Reconciliation controls">
            <div className="fs-rec-head">
              <h2>Reconciliation</h2>
              <button type="button" className="fs-link" aria-expanded={showControls} data-testid="button-toggle-controls" onClick={() => setShowControls((v) => !v)}>{showControls ? "Hide" : "Show"}</button>
            </div>
            <p className="fs-muted">QuickBooks reported totals against totals recalculated from the account lines.</p>
            {showControls && (controls.length ? <ul>{controls.map((c) => {
              const d = diff(c.reportedAmount, c.calculatedAmount);
              const ok = d === "0";
              return <li key={c.key} className={ok ? "is-ok" : "is-off"} data-testid={`row-control-${c.key}`}>
                <div className="fs-rec-name"><span>{c.name}</span><em>{d === null ? "Incomplete" : ok ? "Ties" : "Difference"}</em></div>
                <dl><div><dt>Reported</dt><dd>{money(c.reportedAmount, currency)}</dd></div>
                  <div><dt>Calculated</dt><dd>{money(c.calculatedAmount, currency)}</dd></div>
                  {d !== null && !ok && <div><dt>Variance</dt><dd>{money(String(d), currency)}</dd></div>}</dl>
              </li>;
            })}</ul> : <p className="fs-muted">No reconciliation controls were captured with this revision.</p>)}
          </aside>
        </div>
      </>}
    </div>
  </main>;
}
