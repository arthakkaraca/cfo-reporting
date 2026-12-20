"use client";
import { useMemo, useState } from "react";
import type { FpaView } from "@/lib/fpa/service";
import type { BudgetLine, Drivers, ScenarioKey, VarianceCell } from "@/lib/fpa/engine";
import { LineChart } from "./mini-charts";
import { BudgetEditor } from "./fpa-budget";
import { TOTAL_LABEL, totalAllowed, type DetailLine, type TotalKey } from "@/lib/fpa/drivers";
import { aggregate, buildColumns, type Column, type ColumnOptions } from "@/lib/fpa/columns";
import "./fpa.css";

const SCEN: ScenarioKey[] = ["base", "upside", "downside"];
const SLABEL: Record<ScenarioKey, string> = { base: "Base", upside: "Upside", downside: "Downside" };
const CAT_LABEL: Record<string, string> = { Income: "Revenue", COGS: "Cost of goods sold", Expenses: "Operating expenses", OtherIncome: "Other income", OtherExpenses: "Other expenses" };
const ml = (m: string) => `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m.slice(5, 7)) - 1]} ${m.slice(2, 4)}`;

export default function Fpa({ initial }: { initial: FpaView }) {
  const [view, setView] = useState(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [tab, setTab] = useState<"bva" | "budget" | "forecast">("bva");
  const cur = view.model?.currency ?? "USD";
  const money = (v: number | null | undefined) => (v === null || v === undefined ? "–" : new Intl.NumberFormat("en-US", { style: "currency", currency: /^[A-Z]{3}$/.test(cur) ? cur : "USD", maximumFractionDigits: 0 }).format(v));
  const pct = (v: number | null | undefined) => (v === null || v === undefined ? "–" : `${(v * 100).toFixed(1)}%`);
  const api = `/api/companies/${encodeURIComponent(view.company.id)}/fpa`;

  async function act(body: Record<string, unknown>, label: string) {
    setBusy(label); setError(null); setMessage(null);
    try {
      const res = await fetch(api, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const out = await res.json().catch(() => null) as (FpaView & { message?: string; error?: string }) | null;
      if (!res.ok || !out) { setError(out?.error ?? `Request failed (${res.status}).`); return false; }
      setView(out); if (out.message) setMessage(out.message); return true;
    } catch { setError("The request did not complete. Please try again."); return false; }
    finally { setBusy(null); }
  }
  async function seedVendors(accountId: string): Promise<DetailLine[] | string> {
    try {
      const res = await fetch(api, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "vendorSeed", fiscalYear: view.fiscalYear, accountId }) });
      const out = await res.json().catch(() => null) as { vendorSeed?: { lines: DetailLine[] }; error?: string } | null;
      if (!res.ok || !out) return out?.error ?? `QuickBooks could not be read (${res.status}).`;
      return out.vendorSeed?.lines ?? [];
    } catch { return "QuickBooks could not be read. Please try again."; }
  }
  async function changeYear(y: number) {
    const res = await fetch(`${api}?year=${y}`, { credentials: "include" });
    if (res.ok) { setView(await res.json()); const u = new URL(window.location.href); u.searchParams.set("year", String(y)); window.history.replaceState(null, "", u); }
  }

  const thisYear = new Date().getFullYear();
  const yearOptions = Array.from(new Set([...view.years, view.fiscalYear, thisYear, thisYear + 1])).sort((a, b) => b - a);
  const m = view.model;

  return <main className="co-body fpa" aria-busy={!!busy}>
    <div className="co-eyebrow">Reporting / {view.company.name} / FP&amp;A</div>
    <h1>Budget, forecast &amp; scenarios</h1>
    <p className="co-copy">Build the budget, compare it with QuickBooks actuals, and forecast the next 12 months under three scenarios.</p>

    <section className="fpa-bar">
      <label className="rp-field">Fiscal year<select value={view.fiscalYear} onChange={(e) => changeYear(Number(e.target.value))} disabled={!!busy}>
        {yearOptions.map(y => <option key={y} value={y}>{y}{view.years.includes(y) ? "" : " (no plan yet)"}</option>)}</select></label>
      {view.plan && view.canEdit ? <>
        <button type="button" className="co-btn co-btn-sm co-btn-quiet" disabled={!!busy || !view.qboConnected} onClick={() => act({ action: "refresh", fiscalYear: view.fiscalYear }, "refresh")}>{busy === "refresh" ? "Refreshing…" : "Refresh actuals from QuickBooks"}</button>
        <ExportControl view={view} busy={busy} onExport={(share) => act({ action: "exportSheet", fiscalYear: view.fiscalYear, share }, "export")} />
      </> : null}
      {view.plan?.actualsRefreshedAt ? <span className="fpa-muted">Actuals as of {new Date(view.plan.actualsRefreshedAt).toLocaleString()}{m ? ` · closed through ${m.closedMonths ? ml(m.months[m.closedMonths - 1]!) : "no months yet"}` : ""}</span> : null}
      {view.plan?.spreadsheetUrl ? <a className="fpa-link" href={view.plan.spreadsheetUrl} target="_blank" rel="noopener noreferrer">Open Google Sheet</a> : null}
    </section>
    {!view.qboConnected ? <div className="co-notice is-error">QuickBooks is not connected for this company. Connect it under Accounting / Companies.</div> : null}
    {error ? <div className="co-notice is-error" role="alert">{error}</div> : null}
    {message ? <div className="co-notice" role="status">{message}</div> : null}

    {!view.plan ? <CreatePlan view={view} busy={busy} onCreate={(r, c) => act({ action: "create", fiscalYear: view.fiscalYear, revenueGrowthPct: r, costGrowthPct: c }, "create")} /> : !m ? <p>Refresh actuals to load QuickBooks figures.</p> : <>
      <div className="pt-tabs fpa-tabs" role="tablist">
        {(["bva", "budget", "forecast"] as const).map(k => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "is-on" : ""} onClick={() => setTab(k)}>
          {k === "bva" ? "Budget vs actual" : k === "budget" ? "Edit budget" : "Forecast & scenarios"}</button>)}
      </div>
      {tab === "bva" ? <Bva view={view} money={money} pct={pct} /> : null}
      {tab === "budget" ? <>
        <ExcelBar view={view} busy={busy} onImported={(v) => { setView(v); setMessage(v.message ?? null); setError(null); }} onError={(e) => { setError(e); setMessage(null); }} setBusy={setBusy} />
        <BudgetEditor key={view.plan.updatedAt} view={view} money={money} busy={busy} onSave={(budget) => act({ action: "saveBudget", fiscalYear: view.fiscalYear, budget }, "budget")}
          seedVendors={seedVendors} />
      </> : null}
      {tab === "forecast" ? <ForecastPanel key={view.plan.updatedAt} view={view} money={money} busy={busy} onSave={(scenario, drivers) => act({ action: "saveScenario", fiscalYear: view.fiscalYear, scenario, drivers }, `s-${scenario}`)}
        onRange={(from, to) => act({ action: "saveRange", fiscalYear: view.fiscalYear, from, to }, "range")} /> : null}
      {view.canEdit ? <PublishPanel view={view} busy={busy} onPublish={(commentary) => act({ action: "publish", fiscalYear: view.fiscalYear, commentary }, "publish")} onUnpublish={() => act({ action: "unpublish" }, "unpublish")} /> : null}
    </>}
  </main>;
}

function ExcelBar({ view, busy, onImported, onError, setBusy }: { view: FpaView; busy: string | null; onImported: (v: FpaView & { message?: string }) => void; onError: (e: string) => void; setBusy: (b: string | null) => void }) {
  const base = `/api/companies/${encodeURIComponent(view.company.id)}/fpa`;
  async function upload(file: File) {
    if (!window.confirm(`Replace the whole ${view.fiscalYear} budget with the contents of “${file.name}”?`)) return;
    setBusy("import");
    try {
      const body = new FormData(); body.set("file", file); body.set("fiscalYear", String(view.fiscalYear));
      const res = await fetch(`${base}/import`, { method: "POST", credentials: "include", body });
      const out = await res.json().catch(() => null) as (FpaView & { message?: string; error?: string }) | null;
      if (!res.ok || !out) onError(out?.error ?? `Import failed (${res.status}).`); else onImported(out);
    } catch { onError("The upload did not complete. Please try again."); }
    finally { setBusy(null); }
  }
  return <div className="fpa-excel">
    <a className="co-btn co-btn-sm co-btn-quiet" href={`${base}/template?year=${view.fiscalYear}`}>Download Excel template</a>
    {view.canEdit ? <label className={`co-btn co-btn-sm${busy ? " is-disabled" : ""}`}>{busy === "import" ? "Importing…" : "Import from Excel"}
      <input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden disabled={!!busy}
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) upload(f); }} /></label> : null}
    <span className="fpa-muted">The template lists every account and month, pre-filled with the current budget. Importing replaces this year&apos;s budget.</span>
  </div>;
}

function ExportControl({ view, busy, onExport }: { view: FpaView; busy: string | null; onExport: (share: boolean) => void }) {
  const [share, setShare] = useState(false);
  return <span className="fpa-export">
    <button type="button" className="co-btn co-btn-sm" disabled={!!busy || !view.googleConnected} title={view.googleConnected ? "" : "Connect Google Drive on the Report Packs page first"} onClick={() => onExport(share)}>{busy === "export" ? "Writing Sheet…" : view.plan?.spreadsheetUrl ? "Update Google Sheet" : "Export to Google Sheet"}</button>
    <label className="rp-check"><input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} /> Share (view only) with {view.clientCount ? `${view.clientCount} invited client contact${view.clientCount === 1 ? "" : "s"}` : "invited clients"}</label>
  </span>;
}

function CreatePlan({ view, busy, onCreate }: { view: FpaView; busy: string | null; onCreate: (rev: number, cost: number) => void }) {
  const [rev, setRev] = useState(10), [cost, setCost] = useState(5);
  if (!view.canEdit) return <p className="co-copy">No plan for {view.fiscalYear} yet. An owner or admin can create one.</p>;
  return <section className="pt-card fpa-create">
    <h2>Create the {view.fiscalYear} plan</h2>
    <p className="co-copy">The budget starts from last fiscal year&apos;s actuals in QuickBooks, month by month, adjusted by these growth rates. You can edit every month afterwards.</p>
    <div className="rp-form">
      <label className="rp-field">Revenue growth vs last year (%)<input type="number" step="0.5" value={rev} onChange={(e) => setRev(Number(e.target.value))} /></label>
      <label className="rp-field">Cost growth vs last year (%)<input type="number" step="0.5" value={cost} onChange={(e) => setCost(Number(e.target.value))} /></label>
      <button type="button" className="co-btn" disabled={!!busy || !view.qboConnected} onClick={() => onCreate(rev, cost)}>{busy === "create" ? "Pulling QuickBooks actuals…" : "Create plan"}</button>
    </div>
  </section>;
}

function VarCell({ c, money, pct, showPct }: { c: VarianceCell; money: (v: number | null) => string; pct: (v: number | null) => string; showPct?: boolean }) {
  if (c.variance === null) return <td className="num fpa-muted">–</td>;
  const cls = c.favorable === null ? "" : c.favorable ? "fpa-good" : "fpa-bad";
  return <td className={`num ${cls}`}>{c.favorable === null ? "" : c.favorable ? "▲ " : "▼ "}{showPct ? pct(c.variancePct) : money(c.variance)}</td>;
}

function Bva({ view, money, pct }: { view: FpaView; money: (v: number | null) => string; pct: (v: number | null) => string }) {
  const m = view.model!;
  const [monthly, setMonthly] = useState(false);
  const [detail, setDetail] = useState(false);
  const rows = m.bva.filter(r => detail || r.kind === "total");
  return <section>
    <div className="fpa-sub"><h2>Budget vs actual{monthly ? ", variance by month" : ", year to date"}</h2>
      <span><label className="rp-check"><input type="checkbox" checked={monthly} onChange={(e) => setMonthly(e.target.checked)} /> By month</label>
        <label className="rp-check"><input type="checkbox" checked={detail} onChange={(e) => setDetail(e.target.checked)} /> Show accounts</label></span></div>
    <p className="fpa-muted">▲ favorable · ▼ unfavorable. Revenue above budget and costs below budget are favorable. YTD covers {m.closedMonths} closed month{m.closedMonths === 1 ? "" : "s"}.</p>
    <div className="fpa-scroll"><table className="rp-table fpa-table fpa-firstcol">
      {monthly ? <><thead><tr><th></th>{m.months.map(x => <th key={x} className="num">{ml(x)}</th>)}</tr></thead>
        <tbody>{rows.map(r => <tr key={r.key} className={r.kind === "total" ? "fpa-total" : ""}><td className={r.kind === "account" ? "fpa-indent" : ""}>{r.label}</td>
          {r.months.map((c, i) => i < m.closedMonths ? <VarCell key={i} c={c} money={money} pct={pct} /> : <td key={i} className="num fpa-muted">{money(c.budget)}</td>)}</tr>)}</tbody></>
      : <><thead><tr><th></th><th className="num">Actual YTD</th><th className="num">Budget YTD</th><th className="num">Variance</th><th className="num">Var %</th><th className="num">Full-year budget</th></tr></thead>
        <tbody>{rows.map(r => <tr key={r.key} className={r.kind === "total" ? "fpa-total" : ""}><td className={r.kind === "account" ? "fpa-indent" : ""}>{r.label}</td>
          <td className="num">{money(r.ytd.actual)}</td><td className="num">{money(r.ytd.budget)}</td><VarCell c={r.ytd} money={money} pct={pct} /><VarCell c={r.ytd} money={money} pct={pct} showPct /><td className="num">{money(r.fullYearBudget)}</td></tr>)}</tbody></>}
    </table></div>
    {monthly ? <p className="fpa-muted">Grey figures are budget for months that haven&apos;t closed yet.</p> : null}
  </section>;
}

function ForecastPanel({ view, money, busy, onSave, onRange }: { view: FpaView; money: (v: number | null) => string; busy: string | null; onSave: (s: ScenarioKey, d: Drivers) => void; onRange: (from: string | null, to: string | null) => void }) {
  const m = view.model!;
  const [sel, setSel] = useState<ScenarioKey>("base");
  const [draft, setDraft] = useState<Record<ScenarioKey, Drivers>>(() => JSON.parse(JSON.stringify(m.drivers)));
  const anyForecast = m.forecasts.base ?? m.forecasts.upside ?? m.forecasts.downside;
  const [viewOpts, setViewOpts] = useState<ViewOpts>({ month: true, quarter: false, annual: false, accounts: true });
  const cols = useMemo(() => (anyForecast ? buildColumns(anyForecast.months.map(x => x.month), view.plan?.fyStartMonth ?? 1, viewOpts) : []), [anyForecast, view.plan?.fyStartMonth, viewOpts]);
  const [from, setFrom] = useState(anyForecast?.startMonth ?? ""), [to, setTo] = useState(anyForecast?.endMonth ?? "");
  if (m.forecastNote) return <p className="co-copy">{m.forecastNote}</p>;
  const fc = SCEN.filter(s => m.forecasts[s]);
  const first = m.forecasts[fc[0]!]!;
  const labels = first.months.map(x => ml(x.month));
  const d = draft[sel];
  const upd = (patch: Partial<Drivers>) => setDraft(x => ({ ...x, [sel]: { ...x[sel], ...patch } }));
  const fmonth = first.months[0]!.month;
  const runway = (r: number | null) => (r === null ? `Beyond ${ml(first.endMonth)}` : `${r} months`);
  return <section>
    <div className="fpa-sub"><h2>Forecast {ml(first.startMonth)} – {ml(first.endMonth)}</h2><span className="fpa-muted">Built on the last 3 closed months; months between {ml(first.firstOpenMonth)} and the start are projected so opening balances carry forward.</span></div>
    {view.canEdit ? <div className="rp-form fpa-range">
      <label className="rp-field">Forecast from<input type="month" value={from} min={first.firstOpenMonth} onChange={(e) => setFrom(e.target.value)} /></label>
      <label className="rp-field">to<input type="month" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></label>
      <button type="button" className="co-btn co-btn-sm" disabled={!!busy || !from || !to} onClick={() => onRange(from, to)}>{busy === "range" ? "Recalculating…" : "Apply period"}</button>
      {view.plan?.range ? <button type="button" className="co-btn co-btn-sm co-btn-quiet" disabled={!!busy} onClick={() => onRange(null, null)}>Reset to next 12 months</button> : null}
      <span className="fpa-muted">Up to 36 months after {ml(first.firstOpenMonth)}.</span>
    </div> : null}
    <table className="rp-table fpa-table"><thead><tr><th></th>{fc.map(s => <th key={s} className="num">{SLABEL[s]}</th>)}</tr></thead><tbody>
      <tr><td>Revenue</td>{fc.map(s => <td key={s} className="num">{money(m.forecasts[s]!.totals.revenue)}</td>)}</tr>
      <tr><td>Gross profit</td>{fc.map(s => <td key={s} className="num">{money(m.forecasts[s]!.totals.grossProfit)}</td>)}</tr>
      <tr><td>Operating expenses</td>{fc.map(s => <td key={s} className="num">{money(m.forecasts[s]!.totals.opex)}</td>)}</tr>
      <tr className="fpa-total"><td>Net operating income</td>{fc.map(s => <td key={s} className="num">{money(m.forecasts[s]!.totals.operatingIncome)}</td>)}</tr>
      <tr className="fpa-total"><td>Net income</td>{fc.map(s => <td key={s} className="num">{money(m.forecasts[s]!.totals.netIncome)}</td>)}</tr>
      <tr><td>Ending cash</td>{fc.map(s => <td key={s} className="num">{money(m.forecasts[s]!.endingCash)}</td>)}</tr>
      <tr><td>Cash runway from {ml(first.firstOpenMonth)}</td>{fc.map(s => { const r = m.forecasts[s]!.runwayMonths; return <td key={s} className={`num ${r !== null && r < 6 ? "fpa-bad" : ""}`}>{runway(r)}</td>; })}</tr>
    </tbody></table>
    <div className="fpa-charts">
      <LineChart title="Cash balance by scenario" labels={labels} currency={m.currency} series={fc.map(s => ({ name: SLABEL[s], values: m.forecasts[s]!.months.map(x => x.cash) }))} />
      <LineChart title="Revenue by scenario" labels={labels} currency={m.currency} series={fc.map(s => ({ name: SLABEL[s], values: m.forecasts[s]!.months.map(x => x.revenue) }))} />
    </div>
    <ViewToggles v={viewOpts} set={setViewOpts} />
    <CashFlowTable f={m.forecasts[sel] ?? first} cols={cols} title={`Projected cash flow, ${SLABEL[m.forecasts[sel] ? sel : fc[0]!]} scenario`} money={money} scenarioPicker={
      <span className="pt-tabs fpa-inline-tabs">{fc.map(s => <button key={s} className={sel === s ? "is-on" : ""} onClick={() => setSel(s)}>{SLABEL[s]}</button>)}</span>} />
    <h2>Assumptions</h2>
    <div className="pt-tabs">{SCEN.map(s => <button key={s} className={sel === s ? "is-on" : ""} onClick={() => setSel(s)}>{SLABEL[s]}</button>)}</div>
    <div className="pt-card fpa-drivers">
      <div className="rp-form">
        <label className="rp-field">Revenue growth per month (%)<input type="number" step="0.5" value={d.revenueGrowthPct} onChange={(e) => upd({ revenueGrowthPct: Number(e.target.value) || 0 })} /></label>
        <label className="rp-field">Gross margin (%) <small>blank = recent {m.forecasts[sel]?.base.grossMarginPct.toFixed(1)}%</small><input type="number" step="0.5" value={d.grossMarginPct ?? ""} onChange={(e) => upd({ grossMarginPct: e.target.value === "" ? null : Number(e.target.value) })} /></label>
        <label className="rp-field">Expense growth per month (%)<input type="number" step="0.5" value={d.opexGrowthPct} onChange={(e) => upd({ opexGrowthPct: Number(e.target.value) || 0 })} /></label>
        <label className="rp-field">Days to collect (DSO) <small>blank = {m.forecasts[sel]?.base.dsoDays.toFixed(0)}</small><input type="number" value={d.dsoDays ?? ""} onChange={(e) => upd({ dsoDays: e.target.value === "" ? null : Number(e.target.value) })} /></label>
        <label className="rp-field">Days to pay (DPO) <small>blank = {m.forecasts[sel]?.base.dpoDays.toFixed(0)}</small><input type="number" value={d.dpoDays ?? ""} onChange={(e) => upd({ dpoDays: e.target.value === "" ? null : Number(e.target.value) })} /></label>
      </div>
      <Seasonality value={d.seasonality ?? { mode: "none" }} onChange={(v) => upd({ seasonality: v })} />
      <ItemList title="New hires (monthly cost from the start month)" items={d.hires.map(h => ({ month: h.month, amount: h.monthlyCost, label: h.label }))} firstMonth={fmonth}
        onChange={(items) => upd({ hires: items.map(i => ({ month: i.month, monthlyCost: i.amount, label: i.label })) })} amountLabel="Monthly cost" />
      <ItemList title="One-off cash items (+ in, − out): equipment purchases, loans and repayments, owner draws, tax payments" items={d.cashItems} firstMonth={fmonth} withKind
        onChange={(items) => upd({ cashItems: items })} amountLabel="Amount" />
      {view.canEdit ? <button type="button" className="co-btn" disabled={!!busy} onClick={() => onSave(sel, draft[sel])}>{busy === `s-${sel}` ? "Recalculating…" : `Save ${SLABEL[sel]} scenario`}</button> : null}
    </div>
    <h2>{SLABEL[sel]} scenario {viewOpts.accounts ? "by account" : "summary"}</h2>
    <p className="fpa-muted">Each account starts from its own average of the last 3 closed months. Change the rule on any line, then save the scenario to recalculate.</p>
    <ViewToggles v={viewOpts} set={setViewOpts} />
    {m.forecasts[sel] ? <AccountTable f={m.forecasts[sel]!} cols={cols} accounts={viewOpts.accounts} money={money} overrides={d.accountOverrides ?? {}} canEdit={view.canEdit}
      onChange={(o) => upd({ accountOverrides: o })} /> : null}
  </section>;
}

type Override = NonNullable<Drivers["accountOverrides"]>[string];
type Fc = NonNullable<FpaView["model"]>["forecasts"]["base"] & object;
type ViewOpts = ColumnOptions & { accounts: boolean };
const colClass = (c: Column) => `num${c.kind !== "month" ? " fpa-agg" : ""}`;

function ViewToggles({ v, set }: { v: ViewOpts; set: (v: ViewOpts) => void }) {
  const box = (k: keyof ViewOpts, label: string) => <label className="rp-check"><input type="checkbox" checked={v[k]} onChange={(e) => set({ ...v, [k]: e.target.checked })} /> {label}</label>;
  return <div className="fpa-toggles" role="group" aria-label="Table view">{box("month", "By month")}{box("quarter", "By quarter")}{box("annual", "Annual")}<span className="fpa-sep" />{box("accounts", "Show accounts")}</div>;
}

function AccountTable({ f, cols, accounts, money, overrides, canEdit, onChange }: { f: Fc; cols: Column[]; accounts: boolean; money: (v: number | null) => string;
  overrides: Record<string, Override>; canEdit: boolean; onChange: (o: Record<string, Override>) => void }) {
  const setRule = (id: string, mode: string, value?: number) => {
    const next = { ...overrides };
    if (mode === "driver") delete next[id];
    else if (mode === "ratio") next[id] = overrides[id]?.mode === "ratio" ? overrides[id] : { mode: "ratio", base: { kind: "total", total: f.lines.find(l => l.id === id)?.category === "Income" ? "opex" : "revenue" }, pct: 0, lagMonths: 0 };
    else if (mode === "growth") next[id] = { mode: "growth", pct: value ?? (overrides[id]?.mode === "growth" ? overrides[id].pct : 0) };
    else next[id] = { mode: "fixed", amount: value ?? (overrides[id]?.mode === "fixed" ? overrides[id].amount : 0) };
    onChange(next);
  };
  const cats = ["Income", "COGS", "Expenses", "OtherIncome", "OtherExpenses"];
  const total = (vals: number[]) => vals.reduce((s, v) => s + v, 0);
  const cells = (vals: number[]) => <>{cols.map(c => <td key={c.key} className={colClass(c)}>{money(aggregate(vals, c.idx, "sum"))}</td>)}<td className="num fpa-agg">{money(total(vals))}</td></>;
  const sum = (key: "revenue" | "cogs" | "grossProfit" | "opex" | "operatingIncome" | "otherNet" | "netIncome", label: string) =>
    <tr className="fpa-total" key={key}><th scope="row" className="fpa-stick">{label}</th>{accounts ? <td></td> : null}{cells(f.months.map(x => x[key]))}</tr>;
  return <div className="fpa-scroll"><table className="rp-table fpa-table fpa-frozen">
    <thead><tr><th className="fpa-stick">Account</th>{accounts ? <th>Rule</th> : null}{cols.map(c => <th key={c.key} className={colClass(c)}>{c.label}</th>)}<th className="num fpa-agg">Period total</th></tr></thead>
    <tbody>{cats.flatMap(c => {
      const ls = f.lines.filter(l => l.category === c);
      if (!ls.length) return [];
      const rows = accounts ? [<tr className="fpa-cat" key={`h${c}`}><th scope="rowgroup" className="fpa-stick">{CAT_LABEL[c]}</th><td colSpan={cols.length + 2}></td></tr>,
        ...ls.map(l => { const o = overrides[l.id]; const editable = canEdit && l.id !== "__hires";
          return <tr key={l.id}><th scope="row" className="fpa-stick fpa-indent" title={`Run-rate ${money(l.runRate)} / month`}>{l.name}</th>
            <td className="fpa-rule">{editable ? <span className="fpa-rulebox">
              <select value={o?.mode ?? "driver"} onChange={(e) => setRule(l.id, e.target.value)} aria-label={`Rule for ${l.name}`}>
                <option value="driver">Scenario default</option><option value="growth">Own growth %/mo</option><option value="fixed">Fixed monthly amount</option><option value="ratio">% of account or total</option></select>
              {o?.mode === "growth" ? <input type="number" step="0.5" value={o.pct} onChange={(e) => setRule(l.id, "growth", Number(e.target.value) || 0)} aria-label="Growth % per month" /> : null}
              {o?.mode === "fixed" ? <input type="number" step="100" value={o.amount} onChange={(e) => setRule(l.id, "fixed", Number(e.target.value) || 0)} aria-label="Monthly amount" /> : null}
              {o?.mode === "ratio" ? <RatioRule o={o} self={l} lines={f.lines} onChange={(r) => onChange({ ...overrides, [l.id]: r })} /> : null}
              {!o ? <span className="fpa-muted">{l.rule}</span> : null}</span> : <span className="fpa-muted">{l.rule}</span>}</td>
            {cells(l.values)}</tr>; })] : [];
      if (c === "Income") rows.push(sum("revenue", "Total revenue"));
      if (c === "COGS") rows.push(sum("cogs", "Total cost of goods sold"), sum("grossProfit", "Gross profit"));
      if (c === "Expenses") rows.push(sum("opex", "Total operating expenses"), sum("operatingIncome", "Net operating income"));
      return rows;
    })}
    {!accounts && f.lines.some(l => l.category === "OtherIncome" || l.category === "OtherExpenses") ? sum("otherNet", "Other income (net)") : null}
    {sum("netIncome", "Net income")}
    </tbody></table></div>;
}

function CashFlowTable({ f, cols, title, money, scenarioPicker }: { f: Fc; cols: Column[]; title: string; money: (v: number | null) => string; scenarioPicker: React.ReactNode }) {
  type K = keyof (typeof f.months)[number]["cashFlow"];
  const series = (key: K) => f.months.map(x => x.cashFlow[key]);
  const row = (label: string, key: K, cls = "", mode: "sum" | "first" | "last" = "sum") => {
    const v = series(key);
    const all = f.months.map((_, i) => i);
    return <tr className={cls} key={key}><th scope="row" className="fpa-stick">{label}</th>
      {cols.map(c => { const val = aggregate(v, c.idx, mode); return <td key={c.key} className={`${colClass(c)} ${key === "closing" && val < 0 ? "fpa-bad" : ""}`}>{money(val)}</td>; })}
      <td className="num fpa-agg">{money(aggregate(v, all, mode))}</td></tr>;
  };
  const bal = (label: string, vals: number[]) => <tr><th scope="row" className="fpa-stick fpa-muted">{label}</th>
    {cols.map(c => <td key={c.key} className={`${colClass(c)} fpa-muted`}>{money(aggregate(vals, c.idx, "last"))}</td>)}<td className="num fpa-agg fpa-muted">{money(vals[vals.length - 1] ?? 0)}</td></tr>;
  return <section className="fpa-cf">
    <div className="fpa-sub"><h2>{title}</h2>{scenarioPicker}</div>
    <div className="fpa-scroll"><table className="rp-table fpa-table fpa-frozen">
      <thead><tr><th className="fpa-stick"></th>{cols.map(c => <th key={c.key} className={colClass(c)}>{c.label}</th>)}<th className="num fpa-agg">Period total</th></tr></thead>
      <tbody>
        {row("Opening cash", "opening", "", "first")}
        {row("Net income", "netIncome", "fpa-sub-row")}
        {row("(Increase) / decrease in receivables", "changeAr", "fpa-sub-row")}
        {row("Increase / (decrease) in payables", "changeAp", "fpa-sub-row")}
        {row("Cash from operations", "operating", "fpa-total")}
        {row("Investing (equipment, other assets)", "investing")}
        {row("Financing (loans, repayments, owner draws, capital)", "financing")}
        {row("Other one-off items", "other")}
        {row("Net change in cash", "netChange", "fpa-total")}
        {row("Closing cash", "closing", "fpa-total", "last")}
        {bal("Receivables at period end", f.months.map(x => x.ar))}
        {bal("Payables at period end", f.months.map(x => x.ap))}
      </tbody></table></div>
  </section>;
}

type Item = { month: string; amount: number; label: string; kind?: "investing" | "financing" | "other" };
function ItemList({ title, items, firstMonth, onChange, amountLabel, withKind }: { title: string; items: Item[]; firstMonth: string;
  onChange: (i: Item[]) => void; amountLabel: string; withKind?: boolean }) {
  return <div className="fpa-items"><div className="fpa-items-title">{title}</div>
    {items.map((it, i) => <div className="fpa-item" key={i}>
      <input type="month" value={it.month} onChange={(e) => onChange(items.map((x, k) => (k === i ? { ...x, month: e.target.value } : x)))} aria-label="Month" />
      <input type="number" value={it.amount} onChange={(e) => onChange(items.map((x, k) => (k === i ? { ...x, amount: Number(e.target.value) || 0 } : x)))} aria-label={amountLabel} />
      <input type="text" value={it.label} maxLength={100} placeholder="Description" onChange={(e) => onChange(items.map((x, k) => (k === i ? { ...x, label: e.target.value } : x)))} aria-label="Description" />
      {withKind ? <select value={it.kind ?? "other"} onChange={(e) => onChange(items.map((x, k) => (k === i ? { ...x, kind: e.target.value as Item["kind"] } : x)))} aria-label="Type">
        <option value="investing">Investing (equipment, assets)</option><option value="financing">Financing (loans, draws, capital)</option><option value="other">Other</option></select> : null}
      <button type="button" className="rp-linkbtn" onClick={() => onChange(items.filter((_, k) => k !== i))}>Remove</button>
    </div>)}
    <button type="button" className="rp-linkbtn" onClick={() => onChange([...items, { month: firstMonth, amount: 0, label: "", ...(withKind ? { kind: "other" as const } : {}) }])}>+ Add</button>
  </div>;
}

function PublishPanel({ view, busy, onPublish, onUnpublish }: { view: FpaView; busy: string | null; onPublish: (c: string) => void; onUnpublish: () => void }) {
  const [note, setNote] = useState(view.published?.commentary ?? "");
  const live = view.published?.fiscalYear === view.fiscalYear;
  return <section className="pt-card fpa-publish">
    <h2>Client dashboard</h2>
    <p className="co-copy">{live ? `Published ${new Date(view.published!.publishedAt).toLocaleString()}. Clients see budget vs actual and the three scenarios (not your detailed assumptions). Publishing again updates it.`
      : view.published ? "Another fiscal year's plan is currently on the client dashboard. Publishing replaces it." : "Not published. Clients see the budget-vs-actual summary and scenario results once you publish."}</p>
    <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={5000} rows={3} placeholder="Optional note for the client about the plan" />
    <div className="fpa-row"><button type="button" className="co-btn co-btn-sm" disabled={!!busy} onClick={() => onPublish(note)}>{busy === "publish" ? "Publishing…" : live ? "Update on dashboard" : "Publish to client dashboard"}</button>
      {live ? <button type="button" className="co-btn co-btn-sm co-btn-quiet" disabled={!!busy} onClick={onUnpublish}>Unpublish</button> : null}
      <a className="fpa-link" href={`/portal/${view.company.id}`} target="_blank" rel="noopener noreferrer">Preview client dashboard</a></div>
  </section>;
}

type Ratio = Extract<Override, { mode: "ratio" }>;
function RatioRule({ o, self, lines, onChange }: { o: Ratio; self: { id: string; category: string }; lines: { id: string; name: string; category: string }[]; onChange: (r: Ratio) => void }) {
  const key = o.base.kind === "total" ? `t:${o.base.total}` : `a:${o.base.id}`;
  return <>
    <input type="number" step="0.1" value={o.pct} onChange={(e) => onChange({ ...o, pct: Number(e.target.value) || 0 })} aria-label="Percent" />% of
    <select value={key} aria-label="Based on" onChange={(e) => { const v = e.target.value; onChange({ ...o, base: v.startsWith("t:") ? { kind: "total", total: v.slice(2) as TotalKey } : { kind: "account", id: v.slice(2) } }); }}>
      {(Object.keys(TOTAL_LABEL) as TotalKey[]).filter(t => totalAllowed(self.category as "Income", t)).map(t => <option key={t} value={`t:${t}`}>{TOTAL_LABEL[t]}</option>)}
      {lines.filter(l => l.id !== self.id && l.id !== "__hires").map(l => <option key={l.id} value={`a:${l.id}`}>{l.name}</option>)}
    </select>
    <select value={o.lagMonths} aria-label="Timing" onChange={(e) => onChange({ ...o, lagMonths: Number(e.target.value) })}>
      <option value={0}>same month</option>{[1, 2, 3, 4, 5, 6].map(i => <option key={i} value={i}>{i} mo later</option>)}</select>
  </>;
}

const CAL = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function Seasonality({ value, onChange }: { value: NonNullable<Drivers["seasonality"]>; onChange: (v: NonNullable<Drivers["seasonality"]>) => void }) {
  const w = value.weights ?? Array(12).fill(Math.round(1000 / 12) / 10);
  const tot = Math.round(w.reduce((a, b) => a + b, 0) * 10) / 10;
  return <div className="fpa-items"><div className="fpa-items-title">Revenue seasonality</div>
    <div className="rp-form">
      <label className="rp-field">Shape revenue by month<select value={value.mode} onChange={(e) => onChange({ mode: e.target.value as "none" | "history" | "manual", weights: e.target.value === "manual" ? w : value.weights })}>
        <option value="none">None: equal every month (run-rate)</option><option value="history">Like the last 12 months</option><option value="manual">Manual % per month</option></select></label>
      <span className="fpa-muted">{value.mode === "history" ? "Each month follows its share of revenue over the last 12 closed months; cost of goods that follows revenue moves with it." : value.mode === "manual" ? "Share of the year's revenue per calendar month." : "Revenue grows smoothly from the recent run-rate."}</span>
    </div>
    {value.mode === "manual" ? <div className="fpa-scroll"><table className="rp-table fpa-table fpa-grid"><thead><tr>{CAL.map(c => <th key={c} className="num">{c}</th>)}<th className="num">Total</th></tr></thead>
      <tbody><tr>{w.map((v, j) => <td key={j}><input type="number" step="0.1" min={0} value={v} aria-label={`${CAL[j]} %`} onChange={(e) => onChange({ ...value, weights: w.map((x, q) => (q === j ? Math.max(0, Number(e.target.value) || 0) : x)) })} /></td>)}
        <td className={`num ${Math.abs(tot - 100) > 0.05 ? "fpa-bad" : ""}`}>{tot}%</td></tr></tbody></table></div> : null}
  </div>;
}
