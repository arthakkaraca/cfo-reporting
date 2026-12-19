"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { UserButton } from "@clerk/nextjs";
import type { AccountView, ChartData, MappingInput, ReportingInput, ReportLineView, ReportType, SyncRunView } from "@/lib/accounting/types";
import { accountStatementType, isEligibleAccount } from "@/lib/accounting/statement-types";
import { activityMoney, compareActivity, hasActivity, matchesMappingView, type MappingView } from "@/lib/accounting/mapping-activity";
import "../app/companies.css";
import "./chart-of-accounts.css";

const fmt = (v: string | null, f: string) => {
  if (!v) return f;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? f : d.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }) + " UTC";
};

async function call<T>(url: string, method: string, body: unknown): Promise<T> {
  const res = await fetch(url, { method, credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof j?.error === "string" ? j.error : "Request failed. Try again.");
  return j as T;
}

const stmtLabel = (t: ReportType) => (t === "PROFIT_AND_LOSS" ? "P&L" : "Balance Sheet");
const norm = (v: string) => v.toLowerCase().replace(/[^a-z]/g, "");
const prefs: Record<string, string[]> = {
  income: ["revenue", "sales"], costofgoodssold: ["costofgoodssold", "cogs", "costofsales"],
  expense: ["operatingexpense"], otherincome: ["otherincome"], otherexpense: ["otherincome", "otherexpense"],
  bank: ["assets"], accountsreceivable: ["assets"], othercurrentasset: ["assets"], fixedasset: ["assets"], otherasset: ["assets"],
  accountspayable: ["liabilities"], creditcard: ["liabilities"], othercurrentliability: ["liabilities"], longtermliability: ["liabilities"], equity: ["equity"],
};
function LineOptions({ data, accountType }: { data: ChartData; accountType?: string }) {
  const secs = [...data.template.sections].sort((a, b) => a.position - b.position);
  const keys = accountType ? prefs[norm(accountType)] ?? [] : [];
  const isPref = (n: string) => keys.some((k) => norm(n).includes(k));
  const ordered = [...secs.filter((s) => isPref(s.name)), ...secs.filter((s) => !isPref(s.name))];
  return <>
    {ordered.map((s) => {
      const ls = data.template.lines.filter((l) => l.sectionId === s.id && l.kind === "DETAIL").sort((a, b) => a.position - b.position);
      return ls.length ? <optgroup key={s.id} label={isPref(s.name) ? `Suggested: ${s.name}` : s.name}>{ls.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</optgroup> : null;
    })}
  </>;
}

export default function ChartOfAccounts({ initialData, reporting = false }: { initialData: ChartData; reporting?: boolean }) {
  const router = useRouter();
  const [data, setData] = useState(initialData);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [q, setQ] = useState("");
  const [type, setType] = useState("");
  const [mapF, setMapF] = useState("");
  const [workingView, setWorkingView] = useState<MappingView>("unmappedActivity");
  const [sort, setSort] = useState<"default" | "name" | "activity">("default");
  const [scope, setScope] = useState<"current" | ReportType | "all">("current");
  const reportType = data.template.reportType;
  const rtRef = useRef<ReportType>(reportType);
  const seq = useRef(0);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [bulk, setBulk] = useState("");
  const canManage = data.canManage;
  const base = `/api/companies/${data.company.id}/accounts`;

  async function load(rt: ReportType) {
    const n = ++seq.current;
    const res = await fetch(`${base}?reportType=${rt}${reporting ? "&includeActivity=1" : ""}`, { credentials: "same-origin", headers: { "Content-Type": "application/json" } });
    if (!res.ok) throw new Error("Could not load the latest data. Refresh the page.");
    const d = (await res.json()) as ChartData;
    if (n === seq.current && rtRef.current === rt) setData(d);
    return d;
  }
  const reload = () => load(rtRef.current).catch(() => { throw new Error("Saved, but the latest data could not be reloaded. Refresh the page."); });
  async function chooseType(rt: ReportType) {
    if (rt === rtRef.current || busy !== null) return;
    setBusy("stmt"); setMsg(null);
    try {
      const d = await load(rt);
      rtRef.current = rt; setData(d); setSel(new Set()); setScope("current"); setMapF(""); setBulk("");
      setWorkingView(rt === "PROFIT_AND_LOSS" ? "unmappedActivity" : "unmapped"); setSort("default");
      try { window.history.replaceState(null, "", `?reportType=${rt}`); localStorage.setItem(`coa-rt-${data.company.id}`, rt); } catch {}
    } catch (e) { setMsg({ kind: "err", text: e instanceof Error ? e.message : "Could not switch statement." }); }
    finally { setBusy(null); }
  }
  useEffect(() => {
    let rt: string | null = null;
    try { rt = new URLSearchParams(window.location.search).get("reportType") ?? localStorage.getItem(`coa-rt-${data.company.id}`); } catch {}
    if ((rt === "PROFIT_AND_LOSS" || rt === "BALANCE_SHEET") && rt !== rtRef.current) void chooseType(rt);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  async function run(key: string, ok: string, fn: () => Promise<unknown>) {
    setBusy(key); setMsg(null);
    try { await fn(); await reload(); setMsg({ kind: "ok", text: ok }); return true; }
    catch (e) {
      let message = e instanceof Error ? e.message : "Something went wrong.";
      try { await reload(); } catch { message += " Refresh the page to load the latest status."; }
      setMsg({ kind: "err", text: message }); return false;
    }
    finally { setBusy(null); }
  }
  const sync = () => run("sync", "Sync finished.", () => call<{ run: SyncRunView }>(`${base}/sync`, "POST", {}));
  const map = async (ids: string[], reportLineId: string | null) => {
    const saved = await run("map", reportLineId ? "Mapping saved." : "Mapping removed.", () => call(`${base}/mappings`, "PATCH", { accountIds: ids, reportLineId, reportType: rtRef.current } satisfies MappingInput));
    // Discard prefetched report pages so returning to Management P&L reads
    // the new classification from the same saved financial snapshot.
    if (saved) router.refresh();
    return saved;
  };
  const report = (input: ReportingInput, ok = "Report hierarchy saved.") => run("rep", ok, () => call(`${base}/reporting`, "PATCH", { ...input, reportType: rtRef.current }));

  const byId = useMemo(() => new Map(data.accounts.map((a) => [a.id, a])), [data.accounts]);
  const lineById = useMemo(() => new Map(data.template.lines.map((l) => [l.id, l])), [data.template.lines]);
  const types = useMemo(() => [...new Set(data.accounts.map((a) => a.accountType))].sort(), [data.accounts]);
  const scopeT = scope === "current" ? reportType : scope;
  const activity = data.activity;
  const activityEnabled = reporting && reportType === "PROFIT_AND_LOSS";
  const activityView = workingView === "unmappedActivity" || workingView === "allActivity";
  const rows = useMemo(() => {
    const t = q.trim().toLowerCase();
    const f = data.accounts.filter((a) =>
      (!t || a.name.toLowerCase().includes(t) || (a.accountNumber ?? "").toLowerCase().includes(t) || (a.fullyQualifiedName ?? "").toLowerCase().includes(t)) &&
      (!type || a.accountType === type) &&
      (reporting ? isEligibleAccount(a, reportType) : scopeT === "all" || accountStatementType(a) === scopeT) &&
      (reporting ? matchesMappingView(a, activity?.amounts[a.id], workingView) :
        !mapF || (mapF === "unmapped" ? isEligibleAccount(a, reportType) && !a.reportLineId : !!a.reportLineId)));
    return f.sort((a, b) => {
      const byActivity = activityEnabled && (sort === "activity" || sort === "default" && activityView)
        ? compareActivity(activity?.amounts[a.id], activity?.amounts[b.id]) : 0;
      return byActivity || (a.fullyQualifiedName ?? a.name).localeCompare(b.fullyQualifiedName ?? b.name) || a.id.localeCompare(b.id);
    });
  }, [data.accounts, q, type, mapF, scopeT, reportType, reporting, activity, workingView, activityEnabled, activityView, sort]);
  const depth = (a: AccountView) => {
    if (a.fullyQualifiedName) return a.fullyQualifiedName.split(":").length - 1;
    let d = 0, p = a.parentAccountId ? byId.get(a.parentAccountId) : undefined;
    while (p && d < 8) { d++; p = p.parentAccountId ? byId.get(p.parentAccountId) : undefined; }
    return d;
  };
  const unmapped = data.summary.unmappedAccounts;
  const elig = rows.filter((r) => isEligibleAccount(r, reportType));
  const visibleSel = useMemo(() => new Set(elig.map((r) => r.id)), [elig]);
  const selIds = [...sel].filter((id) => visibleSel.has(id));
  const allSel = elig.length > 0 && elig.every((r) => sel.has(r.id));
  const clearSel = () => { setSel(new Set()); setBulk(""); };
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const lr = data.latestRun;
  const sections = [...data.template.sections].sort((a, b) => a.position - b.position);
  const syncOk = canManage && data.connectionStatus === "connected";

  return (
    <div className="co-page">
      <header className="co-top">
        <Link href="/" className="co-brand"><span className="co-mark" aria-hidden="true">C</span>CFO Reporting</Link>
        <div className="co-actions"><Link href="/companies" className="co-link">Companies</Link><UserButton /></div>
      </header>
      <main className="co-body coa-body">
        {data.template.initialized === false ? (
          <p role="status" className="coa-notice">Reporting setup has not been initialized for this company. Ask a firm owner or administrator to open Reporting Setup. Saved accounts remain available below.</p>
        ) : null}
        <section className="co-head">
          <div>
            <div className="co-eyebrow">{data.company.name} / Chart of Accounts</div>
            <h1>{reporting ? "Reporting setup & account mapping" : "Chart of Accounts"}</h1>
            <p className="co-copy">Accounts copied from QuickBooks. Mapping here never changes the source books.{canManage ? "" : " You have read-only access."}</p>
          </div>
          {canManage ? (
            <button type="button" className={`co-btn${syncOk ? "" : " coa-btn-off"}`} disabled={!syncOk || busy !== null} onClick={sync}>
              {busy === "sync" ? "Syncing..." : "Sync accounts"}
            </button>
          ) : null}
        </section>

        <div aria-live="polite">
          {msg ? <div className={`co-notice${msg.kind === "err" ? " is-error" : ""}`} role={msg.kind === "err" ? "alert" : "status"}>{msg.text}</div> : null}
        </div>
        {canManage && data.connectionStatus !== "connected" ? (
          <div className="co-notice is-error" role="status">
            {data.connectionStatus === "reconnect_required" ? "QuickBooks needs to be reconnected before syncing." : "This company is not connected to QuickBooks."} Existing accounts are kept.
          </div>
        ) : null}

        <section className="coa-card" aria-label="Sync status">
          <h2>Sync status</h2>
          <div className="coa-stats">
            <span>Last successful sync: <strong>{fmt(data.latestSuccessfulSyncAt, "Never")}</strong></span>
            <span>Accounts: <strong>{data.accounts.length}</strong></span>
            <span>Unmapped {stmtLabel(reportType)} accounts: <strong>{unmapped}</strong></span>
          </div>
          {lr ? (
            <div className="coa-stats">
              <span>Latest run: <strong>{lr.status}</strong> ({fmt(lr.startedAt, "")})</span>
              <span>Retrieved {lr.recordsRetrieved}</span><span>Created {lr.recordsCreated}</span>
              <span>Updated {lr.recordsUpdated}</span><span>Deactivated {lr.recordsDeactivated}</span>
            </div>
          ) : <p className="co-copy">No sync has been run.</p>}
          {lr?.status === "failed" ? <div className="co-notice is-error" role="alert">Latest sync failed{lr.errorCode ? ` (${lr.errorCode})` : ""}: {lr.errorMessage ?? "Unknown error"}. Previously synced accounts are preserved.</div> : null}
        </section>

        {activityEnabled ? (
          <section className="coa-card coa-activity-summary" aria-label="YTD mapping summary">
            <h2>Map accounts with financial activity</h2>
            <div className="coa-stats">
              <span>P&amp;L Accounts: <strong>{activity?.summary.accounts ?? data.summary.eligibleAccounts}</strong></span>
              <span>With YTD Activity: <strong>{activity?.summary.withActivity ?? "Unavailable"}</strong></span>
              <span>Mapped with Activity: <strong>{activity?.summary.mappedWithActivity ?? "Unavailable"}</strong></span>
              <span>Unmapped with Activity: <strong>{activity?.summary.unmappedWithActivity ?? "Unavailable"}</strong></span>
              <span>Absolute YTD activity still unmapped: <strong>{activityMoney(activity?.summary.unmappedAbsoluteAmount, activity?.snapshot?.currency)}</strong></span>
            </div>
            {activity?.snapshot ? <>
              <p className="co-copy">Fiscal YTD: {activity.snapshot.start} to {activity.snapshot.end} · {activity.snapshot.basis} · {activity.snapshot.currency}. Saved {fmt(activity.snapshot.fetchedAt, "Unknown")}.</p>
              <Link className="co-link" href={`/companies/${data.company.id}/management-pl?month=${activity.snapshot.month}`}>View Management P&amp;L for this snapshot</Link>
              {activity.summary.unavailableAccounts > 0 ? <p className="co-copy">{activity.summary.unavailableAccounts} P&amp;L accounts have unavailable activity because they do not belong to this snapshot&apos;s connection.</p> : null}
            </> : <p className="co-copy">YTD activity is unavailable: no valid financial snapshot exists for this Company&apos;s current QuickBooks connection. Nothing is treated as zero. Use All Unmapped or All Accounts to map without activity data.</p>}
            {activity && activity.skippedSnapshots > 0 ? <p className="co-copy">Skipped {activity.skippedSnapshots} unsupported or invalid saved snapshots{activity.snapshot ? "; using the most recent valid snapshot" : ""}.</p> : null}
            <p className="co-copy">Activity means absolute YTD amount greater than zero. This page reads saved reports only; it does not request financial data from QuickBooks.</p>
          </section>
        ) : reporting ? <p className="co-copy">Balance Sheet mapping is separate. Financial activity is available only for P&amp;L; Balance Sheet actuals are not included.</p> : null}

        <h2 style={{ fontFamily: "var(--display)", fontWeight: 500 }}>Accounts</h2>
        <div className="coa-tools" role="group" aria-label="Statement">
          <select className="coa-in" aria-label="Report statement" value={reportType} disabled={busy !== null} onChange={(e) => void chooseType(e.target.value as ReportType)}>
            <option value="PROFIT_AND_LOSS">Profit & Loss</option><option value="BALANCE_SHEET">Balance Sheet</option>
          </select>
          {!reporting ? <select className="coa-in" aria-label="Account scope" value={scope} onChange={(e) => { setScope(e.target.value as typeof scope); clearSel(); }}>
            <option value="current">{reportType === "PROFIT_AND_LOSS" ? "P&L Accounts" : "Balance Sheet Accounts"}</option>
            <option value={reportType === "PROFIT_AND_LOSS" ? "BALANCE_SHEET" : "PROFIT_AND_LOSS"}>{reportType === "PROFIT_AND_LOSS" ? "Balance Sheet Accounts" : "P&L Accounts"}</option>
            <option value="all">All Accounts</option>
          </select> : <span className="co-muted">{stmtLabel(reportType)} accounts only</span>}
        </div>
        <div className="coa-tools">
          <input className="coa-in" type="search" aria-label="Search by account name or number" placeholder="Search name or number" value={q} onChange={(e) => { setQ(e.target.value); clearSel(); }} />
          <select className="coa-in" aria-label="Filter by QBO type" value={type} onChange={(e) => { setType(e.target.value); clearSel(); }}>
            <option value="">All types</option>{types.map((t) => <option key={t}>{t}</option>)}
          </select>
          {reporting ? <>
            <select className="coa-in" aria-label="Mapping working view" value={workingView} onChange={(e) => { setWorkingView(e.target.value as MappingView); clearSel(); }}>
              {activityEnabled ? <>
                <option value="unmappedActivity">Unmapped with Activity (recommended)</option>
                <option value="allActivity">All with Activity</option>
              </> : null}
              <option value="unmapped">All Unmapped</option><option value="all">All Accounts</option>
            </select>
            <select className="coa-in" aria-label="Sort accounts" value={sort} onChange={(e) => { setSort(e.target.value as typeof sort); clearSel(); }}>
              <option value="default">{activityEnabled && activityView ? "Largest absolute YTD activity first" : "Account name (default)"}</option>
              <option value="name">Account name A–Z</option>
              {activityEnabled ? <option value="activity">Sort by absolute YTD activity</option> : null}
            </select>
          </> : <select className="coa-in" aria-label="Filter by mapping status" value={mapF} onChange={(e) => { setMapF(e.target.value); clearSel(); }}>
            <option value="">All mapping</option><option value="unmapped">Unmapped</option><option value="mapped">Mapped</option>
          </select>}
          <span className="co-muted" style={{ fontSize: 11 }}>{rows.length} shown</span>
        </div>

        {data.accounts.length === 0 ? (
          <div className="co-list"><div className="co-empty"><strong>No accounts yet</strong><p className="co-copy" style={{ margin: "0 auto" }}>{syncOk ? "Run a sync to copy this company's chart of accounts." : "Accounts appear after an owner or admin syncs a connected company."}</p></div></div>
        ) : (
          <div className="coa-wrap">
            <table className="coa-table">
              <thead><tr>
                {canManage ? <th><input type="checkbox" aria-label="Select all shown" checked={allSel} disabled={elig.length === 0} onChange={() => setSel(allSel ? new Set() : new Set(elig.map((r) => r.id)))} /></th> : null}
                <th>Account Number</th><th>Account Name</th><th>QBO Type</th><th>Detail Type</th><th>Active</th>
                {activityEnabled ? <th className="coa-money">YTD Actual</th> : null}
                <th>{reporting ? "Current Reporting Mapping" : "Reporting Mapping"}</th>
                {reporting && canManage ? <th>Map to</th> : null}
              </tr></thead>
              <tbody>
                {rows.length === 0 ? <tr><td colSpan={6 + Number(canManage) + Number(activityEnabled) + Number(reporting && canManage)} className="co-muted">
                  {activityEnabled && activityView && !activity?.snapshot ? "Activity is unavailable, so accounts cannot be included in an activity-based view. Choose All Unmapped or All Accounts." : "No accounts match these filters."}
                </td></tr> : rows.map((a) => {
                  const line = a.reportLineId ? lineById.get(a.reportLineId) : undefined;
                  const ok = isEligibleAccount(a, reportType);
                  const unknown = accountStatementType(a) === "UNKNOWN";
                  return (
                    <tr key={a.id}>
                      {canManage ? <td><input type="checkbox" aria-label={`Select ${a.name}`} disabled={!ok} checked={ok && sel.has(a.id)} onChange={() => toggle(a.id)} /></td> : null}
                      <td className="coa-num">{a.accountNumber ?? <span className="co-muted">None</span>}</td>
                      <td style={{ paddingLeft: 12 + depth(a) * 16 }} title={a.fullyQualifiedName ?? a.name}>{a.name}</td>
                      <td>{a.accountType}</td>
                      <td>{a.accountSubType ?? <span className="co-muted">None</span>}</td>
                      <td>{!a.sourcePresent ? <span className="coa-tag warn">Missing from QuickBooks</span> : a.active ? <span className="coa-tag ok">Active</span> : <span className="coa-tag">Inactive</span>}</td>
                       {activityEnabled ? <td className={`coa-money${hasActivity(activity?.amounts[a.id]) ? activity?.amounts[a.id]?.startsWith("-") ? " is-negative" : " is-positive" : " co-muted"}`}
                         title={activity?.amounts[a.id] != null ? `Exact YTD amount: ${activity.amounts[a.id]} ${activity.snapshot?.currency ?? ""}` : "No applicable saved activity"}>
                         {activityMoney(activity?.amounts[a.id], activity?.snapshot?.currency)}
                       </td> : null}
                       {reporting && canManage ? <td>{line ? `${data.template.sections.find(s => s.id === line.sectionId)?.name ?? "Section"} → ${line.name}` : <span className="coa-tag warn">Unmapped</span>}</td> : null}
                      <td>
                        {!ok ? (
                          <span className="coa-line" style={{ margin: 0 }}>
                            <span className="coa-tag">{unknown ? "Unclassified" : `Not applicable to ${stmtLabel(reportType)}`}</span>
                            {a.reportLineId ? <span className="co-muted">Legacy mapping retained{line ? `: ${line.name}` : ""}</span> : null}
                            {canManage && a.reportLineId ? <button type="button" className="co-btn co-btn-sm co-btn-quiet" disabled={busy !== null} onClick={() => map([a.id], null)}>Unmap legacy</button> : null}
                          </span>
                        ) : canManage ? (
                          <select className="coa-in" aria-label={`Mapping for ${a.name}`} value={a.reportLineId ?? ""} disabled={busy !== null}
                            onChange={(e) => map([a.id], e.target.value || null)}>
                            <option value="">Unmapped</option>
                            {line && line.kind !== "DETAIL" ? <option value={line.id}>{line.name} (not mappable)</option> : null}
                            <LineOptions data={data} accountType={a.accountType} />
                          </select>
                         ) : line ? `${reporting ? `${data.template.sections.find(s => s.id === line.sectionId)?.name ?? "Section"} → ` : ""}${line.name}` : <span className="coa-tag warn">Unmapped</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {canManage && selIds.length > 0 ? (
          <div className="coa-bar" role="region" aria-label="Bulk mapping">
            <strong>{selIds.length} selected</strong>
            <select className="coa-in" aria-label="Bulk report line" value={bulk} onChange={(e) => setBulk(e.target.value)}>
              <option value="">Choose report line</option><LineOptions data={data} />
            </select>
            <button type="button" className="co-btn co-btn-sm" disabled={!bulk || busy !== null} onClick={async () => { if (await map(selIds, bulk)) clearSel(); }}>Map selected</button>
            <button type="button" className="co-btn co-btn-sm co-btn-quiet" disabled={busy !== null} onClick={async () => { if (await map(selIds, null)) clearSel(); }}>Unmap selected</button>
            <button type="button" className="co-btn co-btn-sm co-btn-quiet" onClick={clearSel}>Clear</button>
          </div>
        ) : null}

        <section className="coa-card" style={{ marginTop: 28 }} aria-label="Report hierarchy">
          <h2>{data.template.name}</h2>
          <p className="co-copy">This report hierarchy is shared across all Companies in your firm: edits apply to every Company. Account mappings are saved per Company. Subtotal and calculated lines are display-only and cannot receive accounts.</p>
          {canManage ? <RenameForm key={data.template.name} name={data.template.name} busy={busy !== null} onSave={(name) => report({ action: "renameTemplate", name }, "Template renamed.")} /> : null}
          {sections.map((s) => (
            <div className="coa-sec" key={s.id}>
              {canManage ? <SectionForm key={s.id + s.name + s.position} id={s.id} name={s.name} position={s.position} busy={busy !== null} onSave={report} /> : <strong>{s.position}. {s.name}</strong>}
              {data.template.lines.filter((l) => l.sectionId === s.id).sort((a, b) => a.position - b.position).map((l) => (
                <LineRow key={l.id + l.name + l.position + l.parentLineId} line={l} siblings={data.template.lines.filter((x) => x.sectionId === s.id && x.id !== l.id)} canManage={canManage} busy={busy !== null} onSave={report} />
              ))}
              {canManage ? <AddLine sectionId={s.id} count={data.template.lines.filter((x) => x.sectionId === s.id).length} lines={data.template.lines.filter((x) => x.sectionId === s.id)} busy={busy !== null} onSave={report} /> : null}
            </div>
          ))}
          {canManage ? <AddSection count={sections.length} busy={busy !== null} onSave={report} /> : null}
        </section>
      </main>
    </div>
  );
}

type Save = (i: ReportingInput, ok?: string) => Promise<boolean>;
const valid = (name: string, pos: string) => name.trim().length > 0 && pos !== "" && Number.isInteger(Number(pos)) && Number(pos) >= 0;

function RenameForm({ name, busy, onSave }: { name: string; busy: boolean; onSave: (n: string) => void }) {
  const [v, setV] = useState(name);
  return (
    <form className="coa-line" onSubmit={(e) => { e.preventDefault(); if (v.trim()) onSave(v.trim()); }}>
      <input className="coa-in" aria-label="Template name" value={v} onChange={(e) => setV(e.target.value)} />
      <button className="co-btn co-btn-sm" disabled={busy || !v.trim() || v.trim() === name}>Rename template</button>
    </form>
  );
}
function SectionForm({ id, name, position, busy, onSave }: { id: string; name: string; position: number; busy: boolean; onSave: Save }) {
  const [n, setN] = useState(name); const [p, setP] = useState(String(position));
  return (
    <form className="coa-line" onSubmit={(e) => { e.preventDefault(); if (valid(n, p)) onSave({ action: "updateSection", id, name: n.trim(), position: Number(p) }, "Section saved."); }}>
      <input className="coa-in coa-pos" type="number" min={0} aria-label={`Position of section ${name}`} value={p} onChange={(e) => setP(e.target.value)} />
      <input className="coa-in" aria-label={`Name of section ${name}`} value={n} onChange={(e) => setN(e.target.value)} style={{ fontWeight: 600 }} />
      <button className="co-btn co-btn-sm co-btn-quiet" disabled={busy || !valid(n, p) || (n.trim() === name && Number(p) === position)}>Save section</button>
    </form>
  );
}
function LineRow({ line, siblings, canManage, busy, onSave }: { line: ReportLineView; siblings: ReportLineView[]; canManage: boolean; busy: boolean; onSave: Save }) {
  const [n, setN] = useState(line.name); const [p, setP] = useState(String(line.position)); const [par, setPar] = useState(line.parentLineId ?? "");
  const kind = line.kind === "DETAIL" ? "Detail" : line.kind === "SUBTOTAL" ? "Subtotal (display only)" : "Calculated (display only)";
  if (!canManage) return <div className="coa-line" style={{ paddingLeft: line.parentLineId ? 24 : 0 }}>{line.position}. {line.name} <span className="coa-tag">{kind}</span></div>;
  const dirty = n.trim() !== line.name || Number(p) !== line.position || (par || null) !== line.parentLineId;
  return (
    <form className="coa-line" onSubmit={(e) => { e.preventDefault(); if (valid(n, p)) onSave({ action: "updateLine", id: line.id, name: n.trim(), position: Number(p), parentLineId: par || null }, "Line saved."); }}>
      <input className="coa-in coa-pos" type="number" min={0} aria-label={`Position of line ${line.name}`} value={p} onChange={(e) => setP(e.target.value)} />
      <input className="coa-in" aria-label={`Name of line ${line.name}`} value={n} onChange={(e) => setN(e.target.value)} />
      <select className="coa-in" aria-label={`Parent of line ${line.name}`} value={par} onChange={(e) => setPar(e.target.value)}>
        <option value="">No parent</option>{siblings.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select>
      <span className="coa-tag">{kind}</span>
      <button className="co-btn co-btn-sm co-btn-quiet" disabled={busy || !valid(n, p) || !dirty}>Save line</button>
    </form>
  );
}
function AddLine({ sectionId, count, lines, busy, onSave }: { sectionId: string; count: number; lines: ReportLineView[]; busy: boolean; onSave: Save }) {
  const [n, setN] = useState(""); const [p, setP] = useState(String(count + 1)); const [par, setPar] = useState("");
  return (
    <form className="coa-line" onSubmit={async (e) => { e.preventDefault(); if (valid(n, p) && await onSave({ action: "addLine", sectionId, name: n.trim(), position: Number(p), parentLineId: par || null }, "Line added.")) { setN(""); setP(String(count + 2)); setPar(""); } }}>
      <input className="coa-in coa-pos" type="number" min={0} aria-label="New line position" value={p} onChange={(e) => setP(e.target.value)} />
      <input className="coa-in" aria-label="New line name" placeholder="New line name" value={n} onChange={(e) => setN(e.target.value)} />
      <select className="coa-in" aria-label="New line parent" value={par} onChange={(e) => setPar(e.target.value)}>
        <option value="">No parent</option>{lines.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select>
      <button className="co-btn co-btn-sm" disabled={busy || !valid(n, p)}>Add line</button>
    </form>
  );
}
function AddSection({ count, busy, onSave }: { count: number; busy: boolean; onSave: Save }) {
  const [n, setN] = useState(""); const [p, setP] = useState(String(count + 1));
  return (
    <form className="coa-line" style={{ marginTop: 14 }} onSubmit={async (e) => { e.preventDefault(); if (valid(n, p) && await onSave({ action: "addSection", name: n.trim(), position: Number(p) }, "Section added.")) { setN(""); setP(String(count + 2)); } }}>
      <input className="coa-in coa-pos" type="number" min={0} aria-label="New section position" value={p} onChange={(e) => setP(e.target.value)} />
      <input className="coa-in" aria-label="New section name" placeholder="New section name" value={n} onChange={(e) => setN(e.target.value)} />
      <button className="co-btn co-btn-sm" disabled={busy || !valid(n, p)}>Add section</button>
    </form>
  );
}
