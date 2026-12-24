"use client";
// Client setup wizard (accounts check, category mapping, accuracy test, go live) and the firm-wide category & rule library.
import { Fragment, useMemo, useState } from "react";
import type { BooksView } from "@/lib/books/service";
import type { Account } from "@/lib/books/bank";
import type { Category } from "@/lib/books/categories";
import { detectDeferrals, type Deferral, detectIntercoAccounts, guessClass, placeholderClass, SOURCE_LABEL, SOURCES, type ClientConfig, type Interco, type SourceKey } from "@/lib/books/sources";

type Act = (b: Record<string, unknown>, l: string) => Promise<boolean>;
const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : "–");
const KIND_LABEL: Record<string, string> = { income: "Income", cogs: "Cost of goods sold", expense: "Operating expense", other: "Other income / expense", balance: "Balance sheet" };
const SRC_LABEL: Record<string, string> = { name: "Name match", history: "Client history", ai: "AI", user: "You" };
const usableAccounts = (view: BooksView) => {
  const unc = new Set(view.settings.uncategorizedIds);
  return (view.catalog?.accounts ?? []).filter(a => a.active && !unc.has(a.id) && a.type !== "Bank" && a.type !== "Credit Card" && a.type !== "Accounts Receivable" && a.type !== "Accounts Payable")
    .sort((a, b) => a.type.localeCompare(b.type) || a.fullName.localeCompare(b.fullName));
};
const AccountSelect = ({ accounts, value, onChange, disabled, label }: { accounts: Account[]; value: string; onChange: (v: string) => void; disabled: boolean; label: string }) => {
  const groups = [...new Set(accounts.map(a => a.type))];
  return <select value={value} disabled={disabled} aria-label={label} className={value ? "" : "bk-missing"} onChange={(e) => onChange(e.target.value)}>
    <option value="">Not mapped</option>{groups.map(g => <optgroup key={g} label={g}>{accounts.filter(a => a.type === g).map(a => <option key={a.id} value={a.id}>{a.fullName}</option>)}</optgroup>)}</select>;
};

export function SetupTab({ view, busy, act }: { view: BooksView; busy: string | null; act: Act }) {
  const accounts = useMemo(() => usableAccounts(view), [view]);
  const active = view.categories.filter(c => c.active);
  const saved = useMemo(() => new Map(view.mapping.map(m => [m.categoryId, m])), [view.mapping]);
  const [edits, setEdits] = useState<Record<string, { accountId: string; confirmed: boolean }>>({});
  const [onlyOpen, setOnlyOpen] = useState(false);
  const cur = (c: Category) => edits[c.id] ?? { accountId: saved.get(c.id)?.accountId ?? "", confirmed: saved.get(c.id)?.confirmed ?? false };
  const mapped = active.filter(c => cur(c).accountId).length, confirmed = active.filter(c => cur(c).confirmed && cur(c).accountId).length;
  const dirty = Object.keys(edits).length > 0;
  const lines = [...new Set(active.map(c => c.line))];
  const acc = view.setup.accuracy;
  const unc = view.settings.uncategorizedIds.map(id => view.catalog?.accounts.find(a => a.id === id)?.name).filter(Boolean);
  const catchAll = (view.catalog?.accounts ?? []).filter(a => a.active && /miscellaneous|^other$|^misc|suspense|ask my accountant/i.test(a.name));
  const dupes = (() => { const m = new Map<string, Account[]>(); for (const a of view.catalog?.accounts ?? []) { if (!a.active) continue; const k = a.name.toLowerCase().replace(/[^a-z]/g, ""); m.set(k, [...(m.get(k) ?? []), a]); } return [...m.values()].filter(v => v.length > 1); })();
  const step = (n: number, title: string, done: boolean, body: React.ReactNode) => <section className={`pt-card bk-step${done ? " is-done" : ""}`}>
    <h2><span className="bk-stepnum" aria-hidden="true">{done ? "✓" : n}</span> {title}{done ? <span className="sr-only"> (done)</span> : null}</h2>{body}</section>;
  return <div className="bk-setupflow">
    <p className="co-copy">Set this client up once. Firm categories and rules are shared by every client; this links them to {view.company.name}&apos;s own chart of accounts and checks how well suggestions would have worked on its recent books.</p>
    {step(1, "Read this client's QuickBooks", !!view.settings.scannedAt && !!view.settings.clearingAccountId, <>
      <p className="fpa-muted">Loads the chart of accounts and learns from the last 12 months of categorized bank and card lines. It also fills the review queue; nothing is posted.</p>
      <div className="fpa-row">
        <button type="button" className="co-btn co-btn-sm" disabled={!!busy || !view.canEdit || !view.qboConnected || view.settings.scanning} onClick={() => act({ action: "scan" }, "scan")}>
          {busy === "scan" || view.settings.scanning ? "Reading QuickBooks…" : view.settings.scannedAt ? "Read again" : "Read QuickBooks"}</button>
        {view.settings.scannedAt ? <span className="fpa-muted">Read {new Date(view.settings.scannedAt).toLocaleString()}</span> : null}
      </div>
      {view.catalog ? <ul className="bk-checklist">
        <li className={unc.length ? "ok" : "warn"}>Uncategorized accounts: {unc.length ? unc.join(", ") : "none found. Choose them under Settings."}</li>
        <li className={view.settings.clearingAccountId ? "ok" : "warn"}>Transfers account: {view.settings.clearingAccountId ? view.catalog.accounts.find(a => a.id === view.settings.clearingAccountId)?.name
          : <>not set. <button type="button" className="rp-linkbtn" disabled={!!busy || !view.canEdit} onClick={() => act({ action: "createClearing" }, "clearing")}>{busy === "clearing" ? "Creating…" : "Create \u201cTransfers in transit\u201d in QuickBooks"}</button></>}</li>
        {catchAll.length ? <li className="warn">Catch-all accounts in use: {catchAll.map(a => a.name).join(", ")}. Lines coded there teach the app little; clean them up over time.</li> : null}
        {dupes.length ? <li className="warn">Accounts with near-identical names: {dupes.map(d => d.map(a => a.fullName).join(" / ")).join("; ")}. Pick one per category below.</li> : null}
      </ul> : null}
    </>)}
    <SourcesStep view={view} busy={busy} act={act} step={step} />
    {step(3, "Map firm categories to this client's accounts", active.length > 0 && confirmed === active.length, <>
      <p className="fpa-muted">Each firm category points to the account this client uses for it. Several categories can share one account (for example Meals and Travel both to “T&amp;E”). Leave a category unmapped if the client never has it. Firm rules only apply to mapped categories.</p>
      <div className="fpa-row bk-maptools">
        <button type="button" className="co-btn co-btn-sm co-btn-quiet" disabled={!!busy || !view.canEdit || !view.catalog} onClick={() => act({ action: "suggestMapping" }, "map").then(ok => ok && setEdits({}))}>
          {busy === "map" ? "Proposing…" : "Propose accounts"}</button>
        <button type="button" className="co-btn co-btn-sm co-btn-quiet" disabled={!view.canEdit} onClick={() => setEdits(e => { const n = { ...e }; for (const c of active) { const v = cur(c); if (v.accountId) n[c.id] = { ...v, confirmed: true }; } return n; })}>Confirm all mapped</button>
        <label className="rp-check"><input type="checkbox" checked={onlyOpen} onChange={(e) => setOnlyOpen(e.target.checked)} /> Only show unconfirmed</label>
        <span className="bk-grow" />
        <span className="fpa-muted">{mapped} of {active.length} mapped · {confirmed} confirmed</span>
        <button type="button" className="co-btn co-btn-sm" disabled={!!busy || !view.canEdit || !dirty}
          onClick={() => act({ action: "saveMapping", entries: Object.entries(edits).map(([categoryId, v]) => ({ categoryId, accountId: v.accountId || null, confirmed: v.confirmed && !!v.accountId })) }, "savemap").then(ok => ok && setEdits({}))}>
          {busy === "savemap" ? "Saving…" : dirty ? "Save mapping" : "Saved"}</button>
      </div>
      {!view.catalog ? <p className="fpa-muted">Read QuickBooks first.</p> : <div className="fpa-scroll"><table className="rp-table bk-table bk-maptable">
        <thead><tr><th>Firm category</th><th>{view.company.name} account</th><th>Suggested by</th><th>Confirmed</th></tr></thead>
        <tbody>{lines.map(line => { const cs = active.filter(c => c.line === line && (!onlyOpen || !cur(c).confirmed)); if (!cs.length) return null;
          return <Fragment key={line}><tr className="fpa-total"><td colSpan={4}>{line}</td></tr>
            {cs.map(c => { const v = cur(c), sv = saved.get(c.id), changed = !!edits[c.id];
              return <tr key={c.id}>
                <td className="fpa-indent">{c.name}<div className="fpa-muted">{KIND_LABEL[c.kind]}{c.direction !== "both" ? ` · money ${c.direction}` : ""}</div></td>
                <td><AccountSelect accounts={accounts} value={v.accountId} disabled={!view.canEdit} label={`Account for ${c.name}`} onChange={(id) => setEdits(e => ({ ...e, [c.id]: { accountId: id, confirmed: !!id } }))} /></td>
                <td className="bk-why">{changed ? <span className="bk-changed">Changed by you</span> : sv ? <><span className={`bk-src bk-src-${sv.source === "user" ? "rule" : sv.source === "ai" ? "ai" : "history"}`}>{SRC_LABEL[sv.source]}</span><div className="fpa-muted">{sv.reason}</div></> : <span className="fpa-muted">–</span>}</td>
                <td><input type="checkbox" checked={v.confirmed && !!v.accountId} disabled={!view.canEdit || !v.accountId} aria-label={`Confirm ${c.name}`} onChange={(e) => setEdits(x => ({ ...x, [c.id]: { ...v, confirmed: e.target.checked } }))} /></td>
              </tr>; })}</Fragment>; })}</tbody></table></div>}
    </>)}
    {step(4, "Test accuracy on recent books", !!acc, <>
      <p className="fpa-muted">Replays the last 90 days of lines this client already categorized: suggestions use only what was known before each line (history, client rules, firm rules) and are compared with how the line was actually booked. AI isn&apos;t used, so the result is a floor. Run it again after fixing the mapping.</p>
      <button type="button" className="co-btn co-btn-sm" disabled={!!busy || !view.canEdit || !view.catalog} onClick={() => act({ action: "runTest" }, "test")}>{busy === "test" ? "Testing… (reads 12 months)" : acc ? "Run again" : "Run accuracy test"}</button>
      {acc ? <Accuracy acc={acc} /> : null}
    </>)}
    {step(5, "Go live", !!view.setup.completedAt, <>
      <ol className="bk-golive">
        <li>In this client&apos;s QuickBooks, for each bank and card account, add a bank rule: <em>money out → Uncategorized Expense</em> and <em>money in → Uncategorized Income</em>, with <em>Automatically confirm</em> on. Put them last in the rule list.</li>
        <li>Use <strong>Check QuickBooks for new lines</strong> and work the Review tab. Approve in small batches at first.</li>
      </ol>
      {view.canEdit ? <button type="button" className="co-btn co-btn-sm" disabled={!!busy} onClick={() => act({ action: "completeSetup", done: !view.setup.completedAt }, "done")}>
        {view.setup.completedAt ? "Reopen setup" : "Mark setup complete"}</button> : null}
    </>)}
  </div>;
}

function Accuracy({ acc }: { acc: NonNullable<BooksView["setup"]["accuracy"]> }) {
  const tile = (label: string, value: string, sub: string) => <div className="bk-tile"><div className="bk-tile-l">{label}</div><div className="bk-tile-v">{value}</div><div className="fpa-muted">{sub}</div></div>;
  return <div className="bk-acc">
    <p className="fpa-muted">Tested {acc.from} to {acc.to}, run {new Date(acc.ranAt).toLocaleString()}.</p>
    <div className="bk-tiles">
      {tile("Overall right", pct(acc.correct, acc.lines), `${acc.correct} of ${acc.lines} lines`)}
      {tile("Coverage", pct(acc.suggested, acc.lines), `${acc.suggested} lines got a suggestion`)}
      {tile("Right when suggested", pct(acc.correct, acc.suggested), `${acc.correct} of ${acc.suggested}`)}
      {tile("Right when confident (80%+)", pct(acc.confidentCorrect, acc.confident), `${acc.confidentCorrect} of ${acc.confident}`)}
    </div>
    <div className="bk-acc-grid">
      <table className="rp-table bk-table"><thead><tr><th>Suggested by</th><th className="num">Lines</th><th className="num">Right</th></tr></thead>
        <tbody>{Object.entries(acc.bySource).map(([k, v]) => <tr key={k}><td>{k === "rule" ? "Client rule" : k === "firm" ? "Firm rule" : k === "history" ? "Client history" : k === "transfer" ? "Transfer" : k}</td><td className="num">{v.suggested}</td><td className="num">{pct(v.correct, v.suggested)}</td></tr>)}</tbody></table>
      <table className="rp-table bk-table"><thead><tr><th>Actual account</th><th className="num">Lines</th><th className="num">Right</th></tr></thead>
        <tbody>{acc.byAccount.slice(0, 12).map(b => <tr key={b.accountId}><td>{b.name}</td><td className="num">{b.lines}</td><td className={`num ${b.correct / b.lines < 0.5 ? "fpa-bad" : ""}`}>{pct(b.correct, b.lines)}</td></tr>)}</tbody></table>
    </div>
    {acc.misses.length ? <><h3>Most common misses</h3><p className="fpa-muted">Fix these with a mapping change, a client rule, or by accepting that this client codes differently (history will learn it).</p>
      <table className="rp-table bk-table"><thead><tr><th>Date</th><th>Description</th><th className="num">Amount</th><th>Booked to</th><th>App suggested</th><th>From</th></tr></thead>
        <tbody>{acc.misses.slice(0, 15).map((m, i) => <tr key={i}><td className="bk-nowrap">{m.date}</td><td>{m.description}</td><td className="num">{m.amount.toFixed(2)}</td><td>{m.actual}</td><td className="fpa-bad">{m.suggested}</td><td>{m.source}</td></tr>)}</tbody></table></> : null}
  </div>;
}

export function LibraryTab({ view, busy, act }: { view: BooksView; busy: string | null; act: Act }) {
  const [edit, setEdit] = useState<null | { id?: string; name: string; kind: string; direction: string; line: string; synonyms: string; active: boolean }>(null);
  const [rule, setRule] = useState({ contains: "", direction: "out", categoryId: "" });
  const [filter, setFilter] = useState("");
  const cats = new Map(view.categories.map(c => [c.id, c]));
  const lines = [...new Set(view.categories.map(c => c.line))];
  const rules = view.firmRules.filter(r => !filter || r.categoryId === filter);
  return <div className="bk-library">
    <p className="co-copy">Shared by every client of the firm. Each client links these categories to its own accounts under Setup; firm rules then work for every client.</p>
    <h2>Categories</h2>
    <div className="fpa-scroll"><table className="rp-table bk-table">
      <thead><tr><th>Category</th><th>Type</th><th>Reporting line</th><th>Also called</th><th>Rules</th><th></th></tr></thead>
      <tbody>{view.categories.map(c => <tr key={c.id} className={c.active ? "" : "bk-inactive"}>
        <td>{c.name}{c.active ? "" : " (off)"}</td><td>{KIND_LABEL[c.kind]}{c.direction !== "both" ? ` · ${c.direction}` : ""}</td><td>{c.line}</td>
        <td className="fpa-muted bk-syn">{c.synonyms.join(", ")}</td><td className="num">{view.firmRules.filter(r => r.categoryId === c.id).length}</td>
        <td>{view.canEdit ? <button type="button" className="rp-linkbtn" onClick={() => setEdit({ id: c.id, name: c.name, kind: c.kind, direction: c.direction, line: c.line, synonyms: c.synonyms.join(", "), active: c.active })}>Edit</button> : null}</td>
      </tr>)}</tbody></table></div>
    {view.canEdit && !edit ? <button type="button" className="co-btn co-btn-sm co-btn-quiet" onClick={() => setEdit({ name: "", kind: "expense", direction: "out", line: "Other Operating Expenses", synonyms: "", active: true })}>Add category</button> : null}
    {edit ? <div className="pt-card bk-edit"><h3>{edit.id ? "Edit category" : "New category"}</h3><div className="rp-form">
      <label className="rp-field">Name<input value={edit.name} maxLength={80} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
      <label className="rp-field">Type<select value={edit.kind} onChange={(e) => setEdit({ ...edit, kind: e.target.value })}>{Object.entries(KIND_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
      <label className="rp-field">Money<select value={edit.direction} onChange={(e) => setEdit({ ...edit, direction: e.target.value })}><option value="out">Out</option><option value="in">In</option><option value="both">Either</option></select></label>
      <label className="rp-field">Reporting line<input list="bk-lines" value={edit.line} maxLength={80} onChange={(e) => setEdit({ ...edit, line: e.target.value })} /><datalist id="bk-lines">{lines.map(l => <option key={l} value={l} />)}</datalist></label>
      <label className="rp-field bk-wide">Also called (comma-separated account names clients use)<input value={edit.synonyms} onChange={(e) => setEdit({ ...edit, synonyms: e.target.value })} /></label>
      <label className="rp-check"><input type="checkbox" checked={edit.active} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} /> In use</label>
    </div><div className="fpa-row">
      <button type="button" className="co-btn co-btn-sm" disabled={!!busy || edit.name.trim().length < 2 || edit.line.trim().length < 2} onClick={() => act({ action: "saveCategory", ...(edit.id ? { id: edit.id } : {}), name: edit.name.trim(), kind: edit.kind, direction: edit.direction,
        line: edit.line.trim(), synonyms: edit.synonyms.split(",").map(x => x.trim()).filter(x => x.length >= 2).slice(0, 30), active: edit.active }, "cat").then(ok => ok && setEdit(null))}>Save</button>
      <button type="button" className="co-btn co-btn-sm co-btn-quiet" onClick={() => setEdit(null)}>Cancel</button></div></div> : null}

    <h2>Firm rules</h2>
    <p className="fpa-muted">A rule matches when the bank description or payee contains its text; the longest match wins. It books to whatever account each client mapped the category to. A client&apos;s own rules, and very consistent client history, take priority.</p>
    <div className="rp-form bk-ruleform">
      <label className="rp-field">Show<select value={filter} onChange={(e) => setFilter(e.target.value)}><option value="">All categories ({view.firmRules.length})</option>{view.categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
    </div>
    <div className="fpa-scroll bk-rules"><table className="rp-table bk-table"><thead><tr><th>Contains</th><th>Money</th><th>Category</th><th></th></tr></thead>
      <tbody>{rules.map(r => <tr key={r.id}><td><code>{r.contains}</code></td><td>{r.direction ?? "either"}</td><td>{cats.get(r.categoryId)?.name}</td>
        <td>{view.canEdit ? <button type="button" className="rp-linkbtn" disabled={!!busy} onClick={() => act({ action: "deleteFirmRule", id: r.id }, "frule")}>Delete</button> : null}</td></tr>)}</tbody></table></div>
    {view.canEdit ? <div className="rp-form bk-ruleform">
      <label className="rp-field">Description contains<input value={rule.contains} maxLength={80} placeholder="e.g. mailchimp" onChange={(e) => setRule({ ...rule, contains: e.target.value })} /></label>
      <label className="rp-field">Money<select value={rule.direction} onChange={(e) => setRule({ ...rule, direction: e.target.value })}><option value="out">Out</option><option value="in">In</option><option value="">Either</option></select></label>
      <label className="rp-field">Category<select value={rule.categoryId} onChange={(e) => setRule({ ...rule, categoryId: e.target.value })}><option value="">Choose…</option>{view.categories.filter(c => c.active).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      <button type="button" className="co-btn co-btn-sm" disabled={!!busy || rule.contains.trim().length < 2 || !rule.categoryId}
        onClick={() => act({ action: "addFirmRule", contains: rule.contains.trim().toLowerCase(), direction: rule.direction || null, categoryId: rule.categoryId }, "frule").then(ok => ok && setRule({ ...rule, contains: "" }))}>Add firm rule</button>
    </div> : null}
  </div>;
}

type StepFn = (n: number, title: string, done: boolean, body: React.ReactNode) => React.ReactNode;
const ALL_SOURCES: SourceKey[] = ["feed", ...SOURCES.map(x => x.key), "manual"];
function SourcesStep({ view, busy, act, step }: { view: BooksView; busy: string | null; act: Act; step: StepFn }) {
  const [cfg, setCfg] = useState<ClientConfig>(view.config);
  const [dirty, setDirty] = useState(false);
  const upd = (p: Partial<ClientConfig>) => { setCfg(c => ({ ...c, ...p })); setDirty(true); };
  const cat = view.catalog;
  const banks = (cat?.accounts ?? []).filter(a => a.active && (a.type === "Bank" || a.type === "Credit Card"));
  const classes = (cat?.classes ?? []);
  const realClasses = classes.filter(c => !placeholderClass(c.name));
  const accts = (cat?.accounts ?? []).filter(a => a.active);
  const prof = view.profile;
  const profOf = (id: string) => prof?.accounts.find(a => a.accountId === id);
  const share = (n: number | undefined, t: number) => (t && n ? `${Math.round((n / t) * 100)}%` : "");
  const detect = () => {
    const pairs = detectIntercoAccounts(accts);
    const add: Interco[] = pairs.map(p => ({ payerClassId: guessClass(p.payer, realClasses) ?? "", payeeClassId: guessClass(p.payee, realClasses) ?? "", dueToAccountId: p.dueToAccountId, dueFromAccountId: p.dueFromAccountId }))
      .filter(p => !cfg.interco.some(x => x.dueToAccountId === p.dueToAccountId));
    upd({ interco: [...cfg.interco, ...add] });
  };
  const incomplete = cfg.interco.some(p => !p.payerClassId || !p.payeeClassId || !p.dueToAccountId || !p.dueFromAccountId)
    || cfg.deferrals.some(d => d.name.trim().length < 2 || d.contains.trim().length < 3 || !d.deferredAccountId || !d.incomeAccountId || !d.classId);
  const sel = (value: string, onChange: (v: string) => void, opts: { id: string; name: string }[], label: string, placeholder = "Choose…") =>
    <select value={value} aria-label={label} disabled={!view.canEdit} className={value ? "" : "bk-missing"} onChange={(e) => onChange(e.target.value)}><option value="">{placeholder}</option>{opts.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}</select>;
  return <>{step(2, "Sources & client rules", !!view.profile && !dirty && view.config.sources.length > 0, <>
    <p className="fpa-muted">First, tell the app what creates this client&apos;s entries. Then check your answer against the last 12 months of the books, and set how each bank and card account is handled.</p>
    {!cat ? <p className="fpa-muted">Read QuickBooks first.</p> : <>
      <h3 className="bk-h3">What creates entries for {view.company.name}?</h3>
      <div className="bk-sourcechips">{ALL_SOURCES.map(k => <label key={k} className={`bk-mode${cfg.sources.includes(k) ? " is-on" : ""}`}>
        <input type="checkbox" checked={cfg.sources.includes(k)} disabled={!view.canEdit} onChange={(e) => upd({ sources: e.target.checked ? [...cfg.sources, k] : cfg.sources.filter(x => x !== k) })} /> {SOURCE_LABEL[k]}</label>)}</div>
      <div className="fpa-row"><button type="button" className="co-btn co-btn-sm co-btn-quiet" disabled={!!busy || !view.canEdit} onClick={() => act({ action: "profileSources" }, "profile")}>
        {busy === "profile" ? "Checking 12 months…" : prof ? "Check against the books again" : "Check against the books"}</button>
        {prof ? <span className="fpa-muted">Checked {new Date(prof.ranAt).toLocaleString()}</span> : null}</div>
      {prof ? (() => { const seen = Object.keys(prof.totals) as SourceKey[]; const missing = seen.filter(k => k !== "manual" && k !== "feed" && !cfg.sources.includes(k)); const unseen = cfg.sources.filter(k => k !== "feed" && k !== "manual" && !seen.includes(k));
        return <>{missing.length ? <div className="co-notice">Found in the books but not ticked: {missing.map(k => SOURCE_LABEL[k]).join(", ")}.</div> : null}
          {unseen.length ? <div className="co-notice">Ticked but not found in the last 12 months: {unseen.map(k => SOURCE_LABEL[k]).join(", ")}. Its entries may not carry a recognizable mark.</div> : null}</>; })() : null}

      <h3 className="bk-h3">Bank and card accounts</h3>
      <div className="fpa-scroll"><table className="rp-table bk-table">
        <thead><tr><th>Account</th><th>Entries in 12 months, by source</th><th>Default class</th><th>Handling</th></tr></thead>
        <tbody>{banks.map(b => { const p = profOf(b.id), owned = cfg.ownedAccounts.includes(b.id);
          return <tr key={b.id}><td>{b.name}<div className="fpa-muted">{b.type}</div></td>
            <td className="bk-mix">{p ? Object.entries(p.bySource).sort((x, y) => (y[1] ?? 0) - (x[1] ?? 0)).map(([k, n]) => <span key={k} className={`bk-srcpill bk-sp-${k}`}>{SOURCE_LABEL[k as SourceKey]} {share(n, p.total)}</span>) : <span className="fpa-muted">{prof ? "no entries" : "not checked"}</span>}</td>
            <td>{sel(cfg.accountClasses[b.id] ?? "", v => { const ac = { ...cfg.accountClasses }; if (v) ac[b.id] = v; else delete ac[b.id]; upd({ accountClasses: ac }); }, realClasses, `Default class for ${b.name}`, "No default")}</td>
            <td><select value={owned ? "owned" : "feed"} disabled={!view.canEdit} aria-label={`Handling for ${b.name}`} onChange={(e) => upd({ ownedAccounts: e.target.value === "owned" ? [...cfg.ownedAccounts, b.id] : cfg.ownedAccounts.filter(x => x !== b.id) })}>
              <option value="feed">Categorize feed lines</option><option value="owned">An integration books it: duplicates only</option></select>
              {p && !owned && Object.entries(p.bySource).some(([k, n]) => k !== "feed" && k !== "manual" && (n ?? 0) / p.total >= 0.8) ? <div className="bk-hint">Mostly booked by an integration: consider &ldquo;duplicates only&rdquo;, and no catch-all bank rule.</div> : null}</td></tr>; })}</tbody></table></div>
      <label className="rp-check"><input type="checkbox" checked={cfg.classRequired} disabled={!view.canEdit} onChange={(e) => upd({ classRequired: e.target.checked })} /> Every line must have a class{classes.some(c => placeholderClass(c.name)) ? ` (${classes.filter(c => placeholderClass(c.name)).map(c => `“${c.name}”`).join(", ")} doesn't count)` : ""}</label>

      <h3 className="bk-h3">Money between this client&apos;s own accounts</h3>
      <div className="bk-sourcechips">
        <label className={`bk-mode${cfg.transferMode === "clearing" ? " is-on" : ""}`}><input type="radio" name="tm" checked={cfg.transferMode === "clearing"} disabled={!view.canEdit} onChange={() => upd({ transferMode: "clearing" })} /> Transfer through a clearing account</label>
        <label className={`bk-mode${cfg.transferMode === "perSide" ? " is-on" : ""}`}><input type="radio" name="tm" checked={cfg.transferMode === "perSide"} disabled={!view.canEdit} onChange={() => upd({ transferMode: "perSide" })} /> Book each side with its class (entities / funds)</label>
      </div>
      {cfg.transferMode === "perSide" ? <>
        <p className="fpa-muted">Each side is booked on its own bank line with that account&apos;s class. Set what the payer and the receiver book to for each pair of classes: a due-to / due-from pair settles an accrual, or expense and income accounts book it to the P&amp;L (e.g. a fee share: expense in the payer&apos;s class, revenue in X&amp;&apos;s). Without a pair, the line waits for you.</p>
        <div className="fpa-scroll"><table className="rp-table bk-table">
          <thead><tr><th>Paying class</th><th>Receiving class</th><th>Payer books to</th><th>Receiver books to</th><th></th></tr></thead>
          <tbody>{cfg.interco.map((p, i) => { const set = (x: Partial<Interco>) => upd({ interco: cfg.interco.map((q, j) => (j === i ? { ...q, ...x } : q)) });
            return <tr key={i}><td>{sel(p.payerClassId, v => set({ payerClassId: v }), realClasses, "Paying class")}</td><td>{sel(p.payeeClassId, v => set({ payeeClassId: v }), realClasses, "Receiving class")}</td>
              <td>{sel(p.dueToAccountId, v => set({ dueToAccountId: v }), accts.map(a => ({ id: a.id, name: a.fullName })), "Payer books to")}</td>
              <td>{sel(p.dueFromAccountId, v => set({ dueFromAccountId: v }), accts.map(a => ({ id: a.id, name: a.fullName })), "Receiver books to")}</td>
              <td>{view.canEdit ? <button type="button" className="rp-linkbtn" onClick={() => upd({ interco: cfg.interco.filter((_, j) => j !== i) })}>Remove</button> : null}</td></tr>; })}</tbody></table></div>
        {view.canEdit ? <div className="fpa-row"><button type="button" className="co-btn co-btn-sm co-btn-quiet" onClick={detect}>Find due-to / due-from pairs in the chart</button>
          <button type="button" className="co-btn co-btn-sm co-btn-quiet" onClick={() => upd({ interco: [...cfg.interco, { payerClassId: "", payeeClassId: "", dueToAccountId: "", dueFromAccountId: "" }] })}>Add pair</button></div> : null}
      </> : null}
      <h3 className="bk-h3">Fees received up front, recognized monthly</h3>
      <p className="fpa-muted">A receipt whose bank text contains the words below goes to the deferred account with its class; the Fee schedules tab then checks that 1/{"{months}"} of it is recognized at each month-end and can post what is missing.</p>
      {cfg.deferrals.length ? <div className="fpa-scroll"><table className="rp-table bk-table">
        <thead><tr><th>Name</th><th>Bank text contains</th><th>Deferred account</th><th>Income account</th><th>Class</th><th>Months</th><th></th></tr></thead>
        <tbody>{cfg.deferrals.map((d, i) => { const set = (x: Partial<Deferral>) => upd({ deferrals: cfg.deferrals.map((q, j) => (j === i ? { ...q, ...x } : q)) });
          const accOpts = accts.map(a => ({ id: a.id, name: a.fullName }));
          return <tr key={d.id}><td><input className="bk-label" value={d.name} maxLength={80} disabled={!view.canEdit} aria-label="Name" onChange={(e) => set({ name: e.target.value })} /></td>
            <td><input className="bk-label" value={d.contains} maxLength={120} disabled={!view.canEdit} aria-label="Bank text contains" placeholder="e.g. XPV CIRCLE I" onChange={(e) => set({ contains: e.target.value })} /></td>
            <td>{sel(d.deferredAccountId, v => set({ deferredAccountId: v }), accOpts.filter(o => /Liabilit/.test(accts.find(a => a.id === o.id)?.type ?? "")), "Deferred account")}</td>
            <td>{sel(d.incomeAccountId, v => set({ incomeAccountId: v }), accOpts.filter(o => /Income/.test(accts.find(a => a.id === o.id)?.type ?? "")), "Income account")}</td>
            <td>{sel(d.classId, v => set({ classId: v }), realClasses, "Class")}</td>
            <td><input type="number" min={1} max={36} value={d.months} disabled={!view.canEdit} aria-label="Months" className="bk-months" onChange={(e) => set({ months: Math.max(1, Math.min(36, Number(e.target.value) || 1)) })} /></td>
            <td>{view.canEdit ? <button type="button" className="rp-linkbtn" onClick={() => upd({ deferrals: cfg.deferrals.filter((_, j) => j !== i) })}>Remove</button> : null}</td></tr>; })}</tbody></table></div> : null}
      {view.canEdit ? <div className="fpa-row"><button type="button" className="co-btn co-btn-sm co-btn-quiet" onClick={() => {
          const add = detectDeferrals(accts).filter(p => !cfg.deferrals.some(x => x.deferredAccountId === p.deferredAccountId))
            .map(p => ({ id: Math.random().toString(36).slice(2, 10), name: `${p.name} fee`, contains: "", deferredAccountId: p.deferredAccountId, incomeAccountId: p.incomeAccountId, classId: "", months: 3 }));
          upd({ deferrals: [...cfg.deferrals, ...add] }); }}>Find deferred / income pairs in the chart</button>
        <button type="button" className="co-btn co-btn-sm co-btn-quiet" onClick={() => upd({ deferrals: [...cfg.deferrals, { id: Math.random().toString(36).slice(2, 10), name: "", contains: "", deferredAccountId: "", incomeAccountId: "", classId: "", months: 3 }] })}>Add schedule</button></div> : null}
      {view.canEdit ? <div className="fpa-row bk-savebar">
        {incomplete ? <span className="bk-err">Complete or remove the unfinished pairs or schedules (each schedule needs bank text, accounts and a class).</span> : null}
        <button type="button" className="co-btn co-btn-sm" disabled={!!busy || !dirty || incomplete} onClick={() => act({ action: "saveConfig", config: cfg }, "cfg").then(ok => ok && setDirty(false))}>{busy === "cfg" ? "Saving…" : dirty ? "Save client rules" : "Saved"}</button></div> : null}
    </>}
  </>)}</>;
}

export function SchedulesTab({ view, busy, act }: { view: BooksView; busy: string | null; act: Act }) {
  const rec = view.recognition;
  const [sel, setSel] = useState<Set<string>>(new Set());
  const keyOf = (r: { deferralId: string; receiptId: string; month: string }) => `${r.deferralId}|${r.receiptId}|${r.month}`;
  const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
  if (!view.config.deferrals.length) return <p className="fpa-muted bk-empty">No fee schedules yet. Add them under Setup → Sources &amp; client rules.</p>;
  const postable = rec?.rows.filter(r => r.status === "missing" || r.status === "partial") ?? [];
  return <section>
    <p className="co-copy">Each fee received is recognized evenly over its schedule&apos;s months, starting with the month it arrived. Entries already in QuickBooks (from FlowFI or anyone) count as posted, so nothing is posted twice.</p>
    <div className="fpa-row">
      <button type="button" className="co-btn co-btn-sm co-btn-quiet" disabled={!!busy || !view.canEdit} onClick={() => act({ action: "recognitionCheck" }, "rec").then(() => setSel(new Set()))}>{busy === "rec" ? "Checking QuickBooks…" : rec ? "Check again" : "Check recognition"}</button>
      {rec ? <span className="fpa-muted">Checked {new Date(rec.checkedAt).toLocaleString()}</span> : null}
      <span className="bk-grow" />
      {view.canEdit && postable.length ? <button type="button" className="co-btn co-btn-sm" disabled={!!busy || !sel.size}
        onClick={() => { if (window.confirm(`Post ${sel.size} recognition entr${sel.size === 1 ? "y" : "ies"} to QuickBooks?`)) void act({ action: "postRecognition", rows: postable.filter(r => sel.has(keyOf(r))).map(r => ({ deferralId: r.deferralId, receiptId: r.receiptId, month: r.month })) }, "postrec").then(() => setSel(new Set())); }}>
        {busy === "postrec" ? "Posting…" : `Post selected (${sel.size})`}</button> : null}
    </div>
    {rec ? <div className="fpa-scroll"><table className="rp-table bk-table">
      <thead><tr><th></th><th>Month</th><th>Schedule</th><th>Receipt</th><th className="num">Due</th><th className="num">Recognized</th><th>Status</th></tr></thead>
      <tbody>{rec.rows.map(r => { const k = keyOf(r), can = r.status === "missing" || r.status === "partial";
        return <tr key={k}><td>{can && view.canEdit ? <input type="checkbox" checked={sel.has(k)} aria-label={`Select ${r.name} ${r.month}`} onChange={(e) => setSel(x => { const n = new Set(x); if (e.target.checked) n.add(k); else n.delete(k); return n; })} /> : null}</td>
          <td className="bk-nowrap">{r.month}</td><td>{r.name}</td><td className="bk-nowrap">{money(r.receiptAmount)} on {r.receiptDate}</td>
          <td className="num">{money(r.amount)}</td><td className="num">{money(r.recognized)}</td>
          <td><span className={`bk-status bk-rec-${r.status}`}>{r.status === "done" ? "Posted" : r.status === "upcoming" ? `Due ${r.monthEnd}` : r.status === "partial" ? "Partly posted" : "Missing"}</span>
            {r.recognizedBy.length ? <div className="fpa-muted">{r.recognizedBy.join(", ")}</div> : null}</td></tr>; })}</tbody></table></div>
      : <p className="fpa-muted bk-empty">Check recognition to compare the schedules with what is in QuickBooks.</p>}
  </section>;
}
