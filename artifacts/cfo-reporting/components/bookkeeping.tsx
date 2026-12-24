"use client";
import { useMemo, useState } from "react";
import type { BooksView } from "@/lib/books/service";
import type { Account, Suggestion } from "@/lib/books/bank";
import "./fpa.css";
import "./bookkeeping.css";
import { LibraryTab, SchedulesTab, SetupTab } from "./bookkeeping-setup";
import { SOURCE_LABEL } from "@/lib/books/sources";

type Row = BooksView["items"][number];
type Draft = { kind: "categorize" | "transfer" | "invoice" | "bill" | "duplicate"; accountId: string; classId: string; vendorId: string; remember: string }; // remember: "" | "client" | "firm:<categoryId>"
const TYPE_ORDER = ["Income", "Other Income", "Cost of Goods Sold", "Expense", "Other Expense", "Bank", "Credit Card", "Other Current Asset", "Fixed Asset", "Other Asset", "Other Current Liability", "Long Term Liability", "Equity"];
const FILTERS = [["ready", "Ready to approve"], ["needs", "Needs you"], ["duplicate", "Already booked"], ["transfer", "Transfers"], ["match", "Invoice & bill matches"], ["failed", "Failed"], ["all", "All open"], ["dismissed", "Dismissed"]] as const;
type Filter = (typeof FILTERS)[number][0];
const money = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 }).format(n);
const draftFrom = (s: Suggestion | null): Draft => ({ kind: s?.kind ?? "categorize", accountId: s && (s.kind === "categorize" || s.kind === "transfer") ? s.accountId : "",
  classId: s?.kind === "categorize" || s?.kind === "transfer" ? s.classId ?? "" : "", vendorId: s?.kind === "categorize" ? s.vendorId ?? "" : "", remember: "" });
const sourceLabel = (s: Suggestion) => (s.source === "rule" ? "Client rule" : s.source === "firm" ? "Firm rule" : s.source === "history" ? "History" : s.source === "ai" ? "AI" : s.source === "transfer" ? "Transfer" : "Match");

export default function Bookkeeping({ initial }: { initial: BooksView }) {
  const [view, setView] = useState(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [tab, setTab] = useState<"setup" | "queue" | "schedules" | "history" | "rules" | "library" | "settings">(initial.setup.completedAt ? "queue" : "setup");
  const [filter, setFilter] = useState<Filter>("ready");
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const api = `/api/companies/${encodeURIComponent(view.company.id)}/bookkeeping`;
  const cat = view.catalog;
  const accounts = useMemo(() => new Map((cat?.accounts ?? []).map(a => [a.id, a])), [cat]);
  const unc = useMemo(() => new Set(view.settings.uncategorizedIds), [view.settings.uncategorizedIds]);

  async function act(body: Record<string, unknown>, label: string) {
    setBusy(label); setError(null); setMessage(null);
    try {
      const res = await fetch(api, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const out = await res.json().catch(() => null) as (BooksView & { message?: string; error?: string }) | null;
      if (!res.ok || !out) { setError(out?.error ?? `Request failed (${res.status}).`); return false; }
      setView(out); if (out.message) setMessage(out.message); return true;
    } catch { setError("The request did not complete. Refresh the page to see what was posted."); return false; }
    finally { setBusy(null); }
  }

  const draftOf = (r: Row) => drafts[r.id] ?? draftFrom(r.suggestion);
  const setDraft = (r: Row, patch: Partial<Draft>) => setDrafts(d => ({ ...d, [r.id]: { ...draftOf(r), ...patch } }));
  const open = view.items.filter(r => r.status === "open" || r.status === "failed");
  const inFilter = (r: Row) => {
    const s = r.suggestion, d = draftOf(r);
    switch (filter) {
      case "dismissed": return r.status === "dismissed";
      case "failed": return r.status === "failed";
      case "all": return r.status !== "dismissed";
      case "transfer": return r.status !== "dismissed" && d.kind === "transfer";
      case "duplicate": return r.status !== "dismissed" && d.kind === "duplicate";
      case "match": return r.status !== "dismissed" && (d.kind === "invoice" || d.kind === "bill");
      case "needs": return r.status === "open" && (!s || s.confidence < 0.8) && !drafts[r.id]?.accountId;
      default: return r.status === "open" && ((!!s && s.confidence >= 0.8) || !!drafts[r.id]?.accountId);
    }
  };
  const rows = view.items.filter(inFilter);
  const countFor = (k: Filter) => view.items.filter(r => { const s = r.suggestion, d = draftOf(r);
    if (k === "dismissed") return r.status === "dismissed"; if (k === "failed") return r.status === "failed"; if (k === "all") return r.status !== "dismissed";
    if (k === "transfer") return r.status !== "dismissed" && d.kind === "transfer"; if (k === "duplicate") return r.status !== "dismissed" && d.kind === "duplicate"; if (k === "match") return r.status !== "dismissed" && (d.kind === "invoice" || d.kind === "bill");
    if (k === "needs") return r.status === "open" && (!s || s.confidence < 0.8) && !drafts[r.id]?.accountId;
    return r.status === "open" && ((!!s && s.confidence >= 0.8) || !!drafts[r.id]?.accountId); }).length;

  const classOk = (d: Draft) => !view.config.classRequired || (d.kind !== "categorize" && d.kind !== "transfer") || (!!d.classId && !/uncategori[sz]ed/i.test(cat?.classes.find(c => c.id === d.classId)?.name ?? ""));
  const ready = (r: Row) => { const d = draftOf(r); return (d.kind === "invoice" || d.kind === "bill" || d.kind === "duplicate" ? !!r.suggestion && r.suggestion.kind === d.kind : !!d.accountId) && classOk(d); };
  const pairOf = (r: Row) => (r.suggestion?.kind === "transfer" && r.suggestion.pairKey ? view.items.find(x => x.item.key === (r.suggestion as { pairKey?: string }).pairKey) : undefined);
  const toggle = (r: Row, on: boolean) => setSelected(sel => {
    const n = new Set(sel); const p = pairOf(r);
    for (const x of [r, ...(p && draftOf(p).kind === "transfer" ? [p] : [])]) { if (on) n.add(x.id); else n.delete(x.id); }
    return n;
  });
  const selRows = open.filter(r => selected.has(r.id));
  const approve = async () => {
    const decisions = selRows.filter(ready).slice(0, 50).map(r => {
      const d = draftOf(r), s = r.suggestion;
      if (d.kind === "invoice" && s?.kind === "invoice") return { id: r.id, kind: "invoice", invoiceId: s.invoiceId, customerId: s.customerId };
      if (d.kind === "bill" && s?.kind === "bill") return { id: r.id, kind: "bill", billId: s.billId, vendorRefId: s.vendorId };
      if (d.kind === "duplicate") return { id: r.id, kind: "duplicate" };
      const firm = d.remember.startsWith("firm:") ? d.remember.slice(5) : null;
      return { id: r.id, kind: d.kind, accountId: d.accountId, classId: d.classId || null, vendorId: d.vendorId || null,
        ...(d.remember === "client" ? { remember: "client" } : firm ? { remember: "firm", categoryId: firm } : {}) };
    });
    if (await act({ action: "approve", decisions }, "approve")) setSelected(new Set());
  };
  const optionsFor = (kind: Draft["kind"], exclude: string) => {
    const list = (cat?.accounts ?? []).filter(a => a.active && !unc.has(a.id) && a.id !== exclude && a.type !== "Accounts Receivable" && a.type !== "Accounts Payable"
      && (kind === "transfer" ? ["Bank", "Credit Card", "Other Current Asset", "Other Current Liability", "Long Term Liability", "Equity"].includes(a.type) : true));
    return TYPE_ORDER.map(t => ({ t, list: list.filter(a => a.type === t).sort((a, b) => a.fullName.localeCompare(b.fullName)) })).filter(g => g.list.length);
  };
  const catsFor = (accountId: string) => view.mapping.filter(m => m.accountId === accountId).map(m => view.categories.find(c => c.id === m.categoryId)).filter((c): c is NonNullable<typeof c> => !!c && c.active);
  const scanning = view.settings.scanning || busy === "scan";

  return <main className="co-body fpa bk" aria-busy={!!busy}>
    <div className="co-eyebrow">Accounting / {view.company.name} / Bookkeeping</div>
    <h1>Bank &amp; card bookkeeping</h1>
    <p className="co-copy">Lines the bank and card feeds left uncategorized in QuickBooks, with a suggested booking for each. Nothing changes in QuickBooks until you approve it, and every posted change can be undone.</p>
    <section className="fpa-bar">
      {view.canEdit ? <button type="button" className="co-btn co-btn-sm" disabled={!!busy || scanning || !view.qboConnected} onClick={() => act({ action: "scan" }, "scan")}>
        {scanning ? "Checking QuickBooks…" : "Check QuickBooks for new lines"}</button> : null}
      <span className="fpa-muted">{view.settings.scannedAt ? `Last checked ${new Date(view.settings.scannedAt).toLocaleString()}` : "Not checked yet"} · last {view.settings.lookbackDays} days
        {view.aiAvailable && view.settings.aiEnabled ? " · AI on" : " · AI off"}</span>
    </section>
    {!view.qboConnected ? <div className="co-notice is-error">QuickBooks is not connected for this company. Connect it under Accounting / Companies.</div> : null}
    {view.settings.scanError && !busy ? <div className="co-notice is-error">Last check failed: {view.settings.scanError}</div> : null}
    {error ? <div className="co-notice is-error" role="alert">{error}</div> : null}
    {message ? <div className="co-notice" role="status">{message}</div> : null}
    {!view.setup.completedAt && tab !== "setup" ? <div className="co-notice">Setup for this client isn&apos;t finished. <button type="button" className="rp-linkbtn" onClick={() => setTab("setup")}>Open setup</button></div> : null}

    <div className="pt-tabs bk-tabs" role="tablist">{([["setup", view.setup.completedAt ? "Setup ✓" : "Setup"], ["queue", `Review (${view.counts.open + view.counts.failed})`], ["schedules", "Fee schedules"], ["history", "Posted & undo"], ["rules", `Client rules (${view.rules.length})`], ["library", "Firm library"], ["settings", "Settings"]] as const).map(([k, l]) =>
      <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "is-on" : ""} onClick={() => setTab(k)}>{l}</button>)}</div>

    {tab === "queue" ? <section>
      <div className="bk-filters" role="group" aria-label="Show">{FILTERS.map(([k, l]) => <button key={k} type="button" className={`bk-chip${filter === k ? " is-on" : ""}`} onClick={() => { setFilter(k); setSelected(new Set()); }}>{l} <span>{countFor(k)}</span></button>)}</div>
      {view.canEdit && filter !== "dismissed" ? <div className="bk-bulk">
        <button type="button" className="co-btn co-btn-sm co-btn-quiet" onClick={() => setSelected(new Set(rows.filter(r => r.status !== "dismissed" && ready(r)).map(r => r.id)))}>Select all with a booking ({rows.filter(r => r.status !== "dismissed" && ready(r)).length})</button>
        <button type="button" className="co-btn co-btn-sm co-btn-quiet" disabled={!selected.size} onClick={() => setSelected(new Set())}>Clear</button>
        <span className="bk-grow" />
        <button type="button" className="co-btn co-btn-sm co-btn-quiet" disabled={!selected.size || !!busy} onClick={() => act({ action: "dismiss", ids: [...selected] }, "dismiss").then(ok => ok && setSelected(new Set()))}>Dismiss</button>
        <button type="button" className="co-btn co-btn-sm" disabled={!selRows.some(ready) || !!busy} onClick={approve}>
          {busy === "approve" ? "Posting to QuickBooks…" : `Approve & post ${Math.min(50, selRows.filter(ready).length)}`}</button>
      </div> : null}
      {filter === "dismissed" && view.canEdit ? <div className="bk-bulk"><span className="bk-grow" /><button type="button" className="co-btn co-btn-sm" disabled={!selected.size || !!busy} onClick={() => act({ action: "restore", ids: [...selected] }, "restore").then(ok => ok && setSelected(new Set()))}>Move back to queue</button></div> : null}
      {!rows.length ? <p className="fpa-muted bk-empty">{view.settings.scannedAt ? "Nothing here." : "Check QuickBooks to load the uncategorized lines."}</p> :
      <div className="fpa-scroll"><table className="rp-table bk-table">
        <thead><tr><th><span className="sr-only">Select</span></th><th>Date</th><th>Bank / card</th><th>Description</th><th className="num">Amount</th><th>Book as</th><th>Why</th></tr></thead>
        <tbody>{rows.map(r => { const it = r.item, s = r.suggestion, d = draftOf(r), sel = selected.has(r.id);
          return <tr key={r.id} className={`${sel ? "bk-sel" : ""}${r.status === "failed" ? " bk-failed" : ""}`}>
            <td><input type="checkbox" checked={sel} disabled={!view.canEdit} aria-label={`Select ${it.description}`} onChange={(e) => toggle(r, e.target.checked)} /></td>
            <td className="bk-nowrap">{it.date}</td>
            <td className="bk-nowrap"><span className={`bk-kind bk-${it.bankKind}`}>{it.bankKind === "card" ? "Card" : "Bank"}</span> {it.bankAccountName}</td>
            <td className="bk-desc"><div>{it.description || <em className="fpa-muted">No description</em>}</div>{it.payeeName ? <div className="fpa-muted">Payee: {it.payeeName}</div> : null}
              {r.status === "failed" && r.statusNote ? <div className="bk-err">{r.statusNote}</div> : null}</td>
            <td className={`num bk-nowrap ${it.direction === "in" ? "bk-in" : ""}`}>{it.direction === "in" ? "+" : "−"}{money(it.amount)}</td>
            <td className="bk-book">
              {d.kind === "duplicate" && s?.kind === "duplicate" ? <div><span className="bk-badge bk-badge-dup">Match</span> Already booked: remove this feed copy
                <div className="fpa-muted">Keeps {s.ofType} {s.ofId}{s.ofSource === "manual" ? " (entered by hand)" : ` from ${SOURCE_LABEL[s.ofSource as keyof typeof SOURCE_LABEL] ?? s.ofSource}`}. Undo recreates the feed copy.</div>
                {view.canEdit ? <button type="button" className="rp-linkbtn" onClick={() => setDraft(r, { kind: "categorize", accountId: "" })}>Not the same: book it instead</button> : null}</div>
              : d.kind === "invoice" || d.kind === "bill" ? <div>
                <span className="bk-badge">{d.kind === "invoice" ? "Customer payment" : "Bill payment"}</span>{" "}
                {s?.kind === "invoice" ? <>Invoice {s.docNumber ? `#${s.docNumber}` : ""} · {cat?.customers.find(c => c.id === s.customerId)?.name}</> : s?.kind === "bill" ? <>Bill {s.docNumber ? `#${s.docNumber}` : ""} · {cat?.vendors.find(v => v.id === s.vendorId)?.name}</> : null}
                {view.canEdit ? <div><button type="button" className="rp-linkbtn" onClick={() => setDraft(r, { kind: "categorize", accountId: "" })}>Book to an account instead</button></div> : null}
              </div> : <div className="bk-pick">
                <select value={d.kind} disabled={!view.canEdit} aria-label="Type" onChange={(e) => setDraft(r, { kind: e.target.value as Draft["kind"], accountId: e.target.value === s?.kind && (s.kind === "categorize" || s.kind === "transfer") ? s.accountId : "" })}>
                  <option value="categorize">Category</option><option value="transfer">{view.config.transferMode === "perSide" ? "Own-account payment (due to / from)" : "Transfer / payment to"}</option>
                  {s?.kind === "invoice" ? <option value="invoice">Customer payment</option> : null}{s?.kind === "bill" ? <option value="bill">Bill payment</option> : null}
                </select>
                <select value={d.accountId} disabled={!view.canEdit} aria-label="Account" className={d.accountId ? "" : "bk-missing"} onChange={(e) => setDraft(r, { accountId: e.target.value })}>
                  <option value="">Choose account…</option>
                  {optionsFor(d.kind, it.bankAccountId).map(g => <optgroup key={g.t} label={g.t}>{g.list.map(a => <option key={a.id} value={a.id}>{a.fullName}</option>)}</optgroup>)}
                </select>
                {(d.kind === "categorize" || d.kind === "transfer") && cat?.classes.length ? <select value={d.classId} disabled={!view.canEdit} aria-label="Class" className={classOk(d) ? "" : "bk-missing"} onChange={(e) => setDraft(r, { classId: e.target.value })}>
                  <option value="">{view.config.classRequired ? "Choose class…" : "No class"}</option>{cat.classes.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select> : null}
                {d.kind === "categorize" && it.txnType === "Purchase" && !it.payeeId && d.vendorId ? <div className="fpa-muted">Vendor: {cat?.vendors.find(v => v.id === d.vendorId)?.name} <button type="button" className="rp-linkbtn" onClick={() => setDraft(r, { vendorId: "" })}>remove</button></div> : null}
                {d.kind === "categorize" && view.canEdit && d.accountId ? <select className="bk-remember" value={d.remember} aria-label="Remember" onChange={(e) => setDraft(r, { remember: e.target.value })}>
                  <option value="">Don&apos;t remember</option><option value="client">Always for this client</option>
                  {catsFor(d.accountId).map(c => <option key={c.id} value={`firm:${c.id}`}>For all clients, as {c.name}</option>)}</select> : null}
              </div>}
            </td>
            <td className="bk-why">{s ? <><span className={`bk-src bk-src-${s.source}`}>{sourceLabel(s)}{s.source !== "rule" ? ` ${Math.round(s.confidence * 100)}%` : ""}</span><div className="fpa-muted">{s.reason}</div>
              {d.kind !== s.kind || ((d.kind === "categorize" || d.kind === "transfer") && (s.kind === "categorize" || s.kind === "transfer") && d.accountId !== s.accountId) ? <div className="bk-changed">Changed by you</div> : null}</>
              : <span className="fpa-muted">No suggestion</span>}</td>
          </tr>; })}</tbody>
      </table></div>}
      <p className="fpa-muted">Up to 50 lines post per click. A transfer between two of the business's own accounts is booked on both sides to the transfers-in-transit account, which should net to zero.</p>
    </section> : null}

    {tab === "setup" ? <SetupTab view={view} busy={busy} act={act} /> : null}
    {tab === "schedules" ? <SchedulesTab view={view} busy={busy} act={act} /> : null}
    {tab === "library" ? <LibraryTab view={view} busy={busy} act={act} /> : null}
    {tab === "history" ? <History view={view} busy={busy} act={act} /> : null}
    {tab === "rules" ? <Rules view={view} accounts={accounts} busy={busy} act={act} optionsFor={optionsFor} /> : null}
    {tab === "settings" ? <Settings view={view} busy={busy} act={act} /> : null}
  </main>;
}

type Act = (b: Record<string, unknown>, l: string) => Promise<boolean>;
function History({ view, busy, act }: { view: BooksView; busy: string | null; act: Act }) {
  if (!view.actions.length) return <p className="fpa-muted bk-empty">Nothing posted yet.</p>;
  return <div className="fpa-scroll"><table className="rp-table bk-table">
    <thead><tr><th>When</th><th>What</th><th>Status</th><th></th></tr></thead>
    <tbody>{view.actions.map(a => <tr key={a.id}>
      <td className="bk-nowrap">{new Date(a.createdAt).toLocaleString()}</td>
      <td>{a.summary}{a.error ? <div className="bk-err">{a.error}</div> : null}</td>
      <td><span className={`bk-status bk-st-${a.status}`}>{a.status === "done" ? "Posted" : a.status === "undone" ? `Undone ${a.undoneAt ? new Date(a.undoneAt).toLocaleDateString() : ""}` : a.status === "failed" ? "Failed (nothing left half-done)" : "Posting…"}</span></td>
      <td>{a.status === "done" && view.canEdit ? <button type="button" className="rp-linkbtn" disabled={!!busy} onClick={() => { if (window.confirm("Undo this change in QuickBooks?")) void act({ action: "undo", actionId: a.id }, `undo-${a.id}`); }}>
        {busy === `undo-${a.id}` ? "Undoing…" : "Undo"}</button> : null}</td>
    </tr>)}</tbody></table></div>;
}

function Rules({ view, accounts, busy, act, optionsFor }: { view: BooksView; accounts: Map<string, Account>; busy: string | null; act: Act;
  optionsFor: (k: Draft["kind"], ex: string) => { t: string; list: Account[] }[] }) {
  const [f, setF] = useState({ contains: "", direction: "out", accountId: "", classId: "" });
  return <section>
    <p className="co-copy">Rules apply before history and AI on every check. A rule matches when the bank description or payee contains its text.</p>
    {view.rules.length ? <table className="rp-table bk-table"><thead><tr><th>Contains</th><th>Direction</th><th>Book to</th><th></th></tr></thead>
      <tbody>{view.rules.map(r => <tr key={r.id}><td><code>{r.contains}</code></td><td>{r.direction === "in" ? "Money in" : r.direction === "out" ? "Money out" : "Either"}</td>
        <td>{accounts.get(r.accountId)?.fullName ?? "(account removed)"}{r.classId ? ` · ${view.catalog?.classes.find(c => c.id === r.classId)?.name ?? ""}` : ""}</td>
        <td>{view.canEdit ? <button type="button" className="rp-linkbtn" disabled={!!busy} onClick={() => act({ action: "deleteRule", id: r.id }, "rule")}>Delete</button> : null}</td></tr>)}</tbody></table>
      : <p className="fpa-muted">No client rules yet. Choose “Always for this client” when approving, or add one below. Rules for every client live in the Firm library.</p>}
    {view.canEdit && view.catalog ? <div className="rp-form bk-ruleform">
      <label className="rp-field">Description contains<input value={f.contains} maxLength={80} onChange={(e) => setF({ ...f, contains: e.target.value })} placeholder="e.g. uber" /></label>
      <label className="rp-field">Direction<select value={f.direction} onChange={(e) => setF({ ...f, direction: e.target.value })}><option value="out">Money out</option><option value="in">Money in</option><option value="">Either</option></select></label>
      <label className="rp-field">Book to<select value={f.accountId} onChange={(e) => setF({ ...f, accountId: e.target.value })}><option value="">Choose account…</option>
        {optionsFor("categorize", "").map(g => <optgroup key={g.t} label={g.t}>{g.list.map(a => <option key={a.id} value={a.id}>{a.fullName}</option>)}</optgroup>)}</select></label>
      <button type="button" className="co-btn co-btn-sm" disabled={!!busy || f.contains.trim().length < 2 || !f.accountId}
        onClick={() => act({ action: "addRule", contains: f.contains.trim(), direction: f.direction || null, accountId: f.accountId, classId: f.classId || null }, "rule").then(ok => ok && setF({ contains: "", direction: "out", accountId: "", classId: "" }))}>Add rule</button>
    </div> : null}
  </section>;
}

function Settings({ view, busy, act }: { view: BooksView; busy: string | null; act: Act }) {
  const accs = view.catalog?.accounts.filter(a => a.active) ?? [];
  const [unc, setUnc] = useState<string[]>(view.settings.uncategorizedIds);
  const [clearing, setClearing] = useState(view.settings.clearingAccountId ?? "");
  const [lookback, setLookback] = useState(view.settings.lookbackDays);
  const [ai, setAi] = useState(view.settings.aiEnabled);
  if (!view.catalog) return <p className="fpa-muted bk-empty">Check QuickBooks once to load this client&apos;s accounts.</p>;
  const pickable = accs.filter(a => !["Bank", "Credit Card", "Accounts Receivable", "Accounts Payable"].includes(a.type));
  return <section className="bk-settings">
    <fieldset><legend>Uncategorized accounts the feed rules post to</legend>
      <div className="bk-checks">{pickable.filter(a => unc.includes(a.id) || /uncategori|ask my|suspense|clearing/i.test(a.name)).map(a =>
        <label key={a.id}><input type="checkbox" checked={unc.includes(a.id)} disabled={!view.canEdit} onChange={(e) => setUnc(e.target.checked ? [...unc, a.id] : unc.filter(x => x !== a.id))} /> {a.fullName} <span className="fpa-muted">({a.type})</span></label>)}</div>
      <label className="rp-field">Add another account<select value="" disabled={!view.canEdit} onChange={(e) => e.target.value && setUnc([...unc, e.target.value])}><option value="">Choose…</option>
        {pickable.filter(a => !unc.includes(a.id)).map(a => <option key={a.id} value={a.id}>{a.fullName}</option>)}</select></label>
    </fieldset>
    <div className="rp-form">
      <label className="rp-field">Transfers in transit account<select value={clearing} disabled={!view.canEdit} onChange={(e) => setClearing(e.target.value)}><option value="">None</option>
        {accs.filter(a => ["Other Current Asset", "Bank", "Other Current Liability"].includes(a.type)).map(a => <option key={a.id} value={a.id}>{a.fullName}</option>)}</select></label>
      <label className="rp-field">Look back<select value={lookback} disabled={!view.canEdit} onChange={(e) => setLookback(Number(e.target.value))}>{[30, 60, 90, 180, 365].map(n => <option key={n} value={n}>{n} days</option>)}</select></label>
      <label className="rp-check"><input type="checkbox" checked={ai} disabled={!view.canEdit || !view.aiAvailable} onChange={(e) => setAi(e.target.checked)} /> AI suggestions {view.aiAvailable ? "" : "(add ANTHROPIC_API_KEY to enable)"}</label>
    </div>
    <p className="fpa-muted">With AI on, only each unexplained line&apos;s date, amount, bank description and payee, plus the chart of accounts, are sent to Anthropic to suggest an account. Each line is sent once.</p>
    {view.canEdit ? <button type="button" className="co-btn co-btn-sm" disabled={!!busy || !unc.length} onClick={() => act({ action: "saveSettings", uncategorizedIds: unc, clearingAccountId: clearing || null, lookbackDays: lookback, aiEnabled: ai }, "settings")}>
      {busy === "settings" ? "Saving…" : "Save settings"}</button> : null}
  </section>;
}
