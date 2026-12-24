"use client";
// Client setup wizard (accounts check, category mapping, accuracy test, go live) and the firm-wide category & rule library.
import { Fragment, useMemo, useState } from "react";
import type { BooksView } from "@/lib/books/service";
import type { Account } from "@/lib/books/bank";
import type { Category } from "@/lib/books/categories";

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
    {step(2, "Map firm categories to this client's accounts", active.length > 0 && confirmed === active.length, <>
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
    {step(3, "Test accuracy on recent books", !!acc, <>
      <p className="fpa-muted">Replays the last 90 days of lines this client already categorized: suggestions use only what was known before each line (history, client rules, firm rules) and are compared with how the line was actually booked. AI isn&apos;t used, so the result is a floor. Run it again after fixing the mapping.</p>
      <button type="button" className="co-btn co-btn-sm" disabled={!!busy || !view.canEdit || !view.catalog} onClick={() => act({ action: "runTest" }, "test")}>{busy === "test" ? "Testing… (reads 12 months)" : acc ? "Run again" : "Run accuracy test"}</button>
      {acc ? <Accuracy acc={acc} /> : null}
    </>)}
    {step(4, "Go live", !!view.setup.completedAt, <>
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
