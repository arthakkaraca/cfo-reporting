"use client";
import { useEffect, useState } from "react";
import type { PackView } from "@/lib/report-packs/service";
import type { ClientAccessRow } from "@/lib/portal/types";
import "./report-packs.css";

const when = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(); };
const GOOGLE_MESSAGES: Record<string, string> = {
  connected: "Google Drive is connected. Report packs will be saved to a \"CFO Reporting\" folder in that Drive.",
  disconnected: "Google Drive was disconnected. Spreadsheets already created remain in Drive.",
  configuration: "Google is not configured yet. Add GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REDIRECT_URI in Replit Secrets.",
  encryption: "QBO_TOKEN_ENCRYPTION_KEY must be configured before connecting Google.",
  denied: "Google access was not granted.",
  auth_revoked: "Google access was revoked. Connect Google again.",
};

export default function ReportPacks({ initial, notice }: { initial: PackView; notice: { google?: string; reason?: string } }) {
  const [view, setView] = useState(initial);
  const [month, setMonth] = useState(initial.defaultMonth);
  const [basis, setBasis] = useState<"Company" | "Accrual" | "Cash">("Company");
  const [busy, setBusy] = useState(false);
  const [replaceExisting, setReplaceExisting] = useState(true);
  const [publishing, setPublishing] = useState<string | null>(null); // run id whose note editor is open
  const [note, setNote] = useState("");
  const [clients, setClients] = useState<ClientAccessRow[] | null>(null);
  const [inviteEmail, setInviteEmail] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const portalApi = `/api/companies/${encodeURIComponent(initial.company.id)}/portal`;
  useEffect(() => { fetch(portalApi, { credentials: "include" }).then(r => r.ok ? r.json() : null).then(b => b && setClients(b.clients)).catch(() => {}); }, [portalApi]);

  async function portal(body: Record<string, unknown>) {
    setError(null); setMessage(null);
    const res = await fetch(portalApi, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const out = await res.json().catch(() => null) as { error?: string; message?: string; clients?: ClientAccessRow[] } | null;
    if (!res.ok) { setError(out?.error ?? `Request failed (${res.status}).`); return false; }
    if (out?.clients) setClients(out.clients);
    if (out?.message) setMessage(out.message);
    const refreshed = await fetch(api, { credentials: "include" }).then(r => r.ok ? r.json() : null).catch(() => null);
    if (refreshed) setView(refreshed);
    return true;
  }
  const [error, setError] = useState<string | null>(null);
  const [lastUrl, setLastUrl] = useState<string | null>(null);
  const returnTo = `/companies/${view.company.id}/report-packs`;
  const api = `/api/companies/${encodeURIComponent(view.company.id)}/report-packs`;
  const googleNotice = notice.google === "error" ? GOOGLE_MESSAGES[notice.reason ?? ""] ?? "Google could not be connected. Please try again."
    : notice.google ? GOOGLE_MESSAGES[notice.google] : null;

  async function generate() {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) { setError("Choose a reporting month."); return; }
    setBusy(true); setError(null); setLastUrl(null);
    try {
      const res = await fetch(api, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ month, basis, replaceExisting }) });
      const body = await res.json().catch(() => null) as (PackView & { error?: string }) | null;
      if (!res.ok || !body) {
        setError(body?.error?.slice(0, 300) ?? `Generation failed (${res.status}).`);
        const refreshed = await fetch(api, { credentials: "include" }).then(r => r.ok ? r.json() : null).catch(() => null);
        if (refreshed) setView(refreshed);
        return;
      }
      setView(body);
      setLastUrl(body.runs.find(r => r.status === "succeeded")?.spreadsheetUrl ?? null);
    } catch { setError("The request did not complete. Check the history below before trying again."); }
    finally { setBusy(false); }
  }

  const ready = view.qboConnected && view.google.connected;
  return <main className="co-body rp" aria-busy={busy}>
    <div className="co-eyebrow">Reporting / {view.company.name} / Report Packs</div>
    <h1>Report Packs{view.qboEnvironment === "sandbox" ? <span className="rp-env" title="Set QBO_ENVIRONMENT=production for real client books">QBO sandbox</span> : null}</h1>
    <p className="co-copy">Pull this company&apos;s reports live from QuickBooks for a month and save them as a formatted Google Sheet.</p>
    <ul className="rp-contents">
      <li>KPI summary</li><li>Management P&amp;L (month, prior month, last year, YTD)</li>
      <li>P&amp;L by month (fiscal YTD)</li><li>Balance Sheet with month-over-month change</li>
      <li>Cash Flow by month (fiscal YTD)</li><li>AR and AP aging</li><li>Reconciliation &amp; unmapped accounts</li>
    </ul>

    {googleNotice ? <div className={`co-notice${notice.google === "error" ? " is-error" : ""}`} style={{ marginTop: 18 }} role="status">{googleNotice}</div> : null}

    <section className="rp-card" aria-label="Google Drive connection">
      <div><strong>Google Drive</strong>
        <p>{view.google.connected ? `Connected${view.google.email ? ` as ${view.google.email}` : ""}. Packs are saved to CFO Reporting / ${view.company.name}.` : "Not connected. Connect the Google account whose Drive should hold the reports."}</p></div>
      {view.canGenerate ? <form method="post" action={view.google.connected ? "/api/google/disconnect" : "/api/google/connect"}>
        <input type="hidden" name="returnTo" value={returnTo} />
        <button className={`co-btn co-btn-sm${view.google.connected ? " co-btn-quiet" : ""}`} type="submit">{view.google.connected ? "Disconnect" : "Connect Google Drive"}</button>
      </form> : null}
    </section>
    {!view.qboConnected ? <div className="co-notice is-error" style={{ marginTop: 12 }}>QuickBooks is not connected for this company. Connect it under Accounting / Companies.</div> : null}

    {view.canGenerate ? <section className="rp-form" aria-label="Generate a report pack">
      <label className="rp-field">Reporting month
        <input type="month" min="2000-01" max="2199-12" value={month} onChange={(e) => setMonth(e.target.value)} disabled={busy} data-testid="input-pack-month" /></label>
      <label className="rp-field">Accounting basis
        <select value={basis} onChange={(e) => setBasis(e.target.value as typeof basis)} disabled={busy}>
          <option value="Company">Company default</option><option value="Accrual">Accrual</option><option value="Cash">Cash</option>
        </select></label>
      <label className="rp-check"><input type="checkbox" checked={replaceExisting} onChange={(e) => setReplaceExisting(e.target.checked)} disabled={busy} />
        Update this month&apos;s existing Sheet (same link) instead of creating a new file</label>
      <button type="button" className="co-btn" onClick={generate} disabled={busy || !ready} data-testid="button-generate-pack">
        {busy ? "Generating… (up to a minute)" : "Generate Google Sheet"}</button>
    </section> : <p className="co-copy" style={{ marginTop: 16 }}>Read-only access: owners and admins generate report packs. You can open existing packs below.</p>}

    {error ? <div className="co-notice is-error" style={{ marginTop: 14 }} role="alert">{error}</div> : null}
    {lastUrl ? <div className="co-notice" style={{ marginTop: 14 }} role="status">Report pack ready. <a href={lastUrl} target="_blank" rel="noopener noreferrer">Open the Google Sheet</a></div> : null}

    <h2>History</h2>
    {view.runs.length === 0 ? <p className="co-copy">No report packs yet.</p> :
    <table className="rp-table"><thead><tr><th>Month</th><th>Basis</th><th>Status</th><th>Created</th><th>Sheet</th><th>Client dashboard</th></tr></thead>
      <tbody>{view.runs.map(r => <tr key={r.id}>
        <td>{r.month}</td><td>{r.basis === "Company" ? "Company default" : r.basis}</td>
        <td><span className={`rp-badge ${r.status}`}>{r.status === "succeeded" ? "Ready" : r.status === "failed" ? "Failed" : "Generating"}</span>{r.error ? <span className="rp-err">{r.error}</span> : null}</td>
        <td>{when(r.createdAt)}</td>
        <td>{r.spreadsheetUrl ? <a href={r.spreadsheetUrl} target="_blank" rel="noopener noreferrer">Open</a> : "–"}</td>
        <td>{r.published ? <span className="rp-badge succeeded">Published</span> : null}
          {view.canGenerate && r.status === "succeeded" && r.hasSnapshot ? <>
            {publishing === r.id ? <div className="rp-publish">
              <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={5000} rows={4} placeholder="Optional note for the client, e.g. highlights for the month" />
              <span><button type="button" className="co-btn co-btn-sm" onClick={async () => { if (await portal({ action: "publish", runId: r.id, commentary: note })) setPublishing(null); }}>{r.published ? "Update" : "Publish"}</button>
                <button type="button" className="co-btn co-btn-sm co-btn-quiet" onClick={() => setPublishing(null)}>Cancel</button></span>
            </div> : <button type="button" className="rp-linkbtn" onClick={() => { setPublishing(r.id); setNote(""); }}>{r.published ? "Edit note" : "Publish…"}</button>}
            {r.published && publishing !== r.id ? <button type="button" className="rp-linkbtn" onClick={() => portal({ action: "unpublish", month: r.month })}>Unpublish</button> : null}
          </> : r.status === "succeeded" && !r.hasSnapshot ? <span className="rp-muted">Generate again to publish</span> : null}
        </td>
      </tr>)}</tbody></table>}

    <h2>Client dashboard access</h2>
    <p className="co-copy">Invited people sign in and see only {view.company.name}&apos;s published months: KPIs, trends, your note and the reports. <a href={`/portal/${view.company.id}`} target="_blank" rel="noopener noreferrer">Preview the client dashboard</a></p>
    {message ? <div className="co-notice" style={{ marginTop: 12 }} role="status">{message}</div> : null}
    {view.canGenerate ? <form className="rp-form" onSubmit={async (e) => { e.preventDefault(); if (await portal({ action: "invite", email: inviteEmail })) setInviteEmail(""); }}>
      <label className="rp-field">Client email<input type="email" required value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} placeholder="name@client.com" /></label>
      <button type="submit" className="co-btn">Invite</button>
    </form> : null}
    {clients === null ? null : clients.length === 0 ? <p className="co-copy" style={{ marginTop: 12 }}>No one has access yet.</p> :
    <table className="rp-table" style={{ marginTop: 12 }}><thead><tr><th>Email</th><th>Status</th><th>Invited</th><th></th></tr></thead>
      <tbody>{clients.map(c => <tr key={c.id}><td>{c.email}</td>
        <td><span className={`rp-badge ${c.status === "active" ? "succeeded" : c.status === "revoked" ? "failed" : "running"}`}>{c.status === "active" ? "Signed in" : c.status === "revoked" ? "Removed" : "Invited"}</span></td>
        <td>{when(c.invitedAt)}</td>
        <td>{view.canGenerate && c.status !== "revoked" ? <button type="button" className="rp-linkbtn" onClick={() => portal({ action: "revoke", id: c.id })}>Remove access</button> : null}</td></tr>)}</tbody></table>}
  </main>;
}
