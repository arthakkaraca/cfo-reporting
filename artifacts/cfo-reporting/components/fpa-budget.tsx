"use client";
// Budget editor: typed amounts, dependencies (% of an account or total, with lag), detail lines
// (vendors, units x rate, payroll, free-form) and annual amounts spread by seasonality.
import { Fragment, useMemo, useState } from "react";
import type { FpaView } from "@/lib/fpa/service";
import type { BudgetLine, Category } from "@/lib/fpa/engine";
import { DETAIL_LABEL, detailAmounts, driverLabel, historyWeights, newId, priorYearFromHistory, resolveBudget, SPREAD_LABEL, suggestRatio, TOTAL_LABEL, totalAllowed,
  type AccountDriver, type BaseRef, type DetailLine, type SpreadMethod, type TotalKey } from "@/lib/fpa/drivers";

const CAT_LABEL: Record<string, string> = { Income: "Revenue", COGS: "Cost of goods sold", Expenses: "Operating expenses", OtherIncome: "Other income", OtherExpenses: "Other expenses" };
const CATS: Category[] = ["Income", "COGS", "Expenses", "OtherIncome", "OtherExpenses"];
const ml = (m: string) => `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m.slice(5, 7)) - 1]} ${m.slice(2, 4)}`;
const sum = (v: number[]) => v.reduce((a, b) => a + b, 0);
const num = (s: string) => { const n = Number(s); return Number.isFinite(n) ? n : 0; };
type Mode = "amounts" | "driver" | "details" | "spread";
const modeOf = (l: BudgetLine): Mode => (l.driver ? "driver" : l.details?.length ? "details" : l.spread ? "spread" : "amounts");
const prevMonths = (months: string[]) => months.map(m => `${Number(m.slice(0, 4)) - 1}${m.slice(4)}`);

export function BudgetEditor({ view, money, busy, onSave, seedVendors }: { view: FpaView; money: (v: number | null) => string; busy: string | null;
  onSave: (b: BudgetLine[]) => void; seedVendors: (accountId: string) => Promise<DetailLine[] | string> }) {
  const m = view.model!;
  const initial = useMemo(() => {
    const lines: BudgetLine[] = view.plan!.budget.map(b => JSON.parse(JSON.stringify(b)) as BudgetLine);
    for (const r of m.bva) if (r.kind === "account" && !lines.some(l => l.id === r.key) && r.category) lines.push({ id: r.key, name: r.label, category: r.category, amounts: Array(12).fill(0) });
    return lines;
  }, [view.plan, m.bva]);
  const [lines, setLines] = useState<BudgetLine[]>(initial);
  const [dirty, setDirty] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const prior = useMemo(() => priorYearFromHistory(m.history, prevMonths(m.months)), [m.history, m.months]);
  const resolved = useMemo(() => resolveBudget(lines, prior, id => historyWeights(m.history, id, m.months)), [lines, prior, m.history, m.months]);
  const amountsOf = (id: string) => resolved.lines.find(l => l.id === id)?.amounts ?? Array(12).fill(0) as number[];
  const names = useMemo(() => new Map(lines.map(l => [l.id, l.name])), [lines]);
  const update = (id: string, f: (l: BudgetLine) => BudgetLine) => { setLines(ls => ls.map(l => (l.id === id ? f(l) : l))); setDirty(true); };
  const setCell = (id: string, j: number, v: number) => update(id, l => ({ ...l, amounts: l.amounts.map((a, q) => (q === j ? v : a)) }));
  const scale = (id: string) => {
    const p = window.prompt("Adjust every month of this line by what percent? (e.g. 5 or -10)", "5");
    const n = p === null ? NaN : Number(p);
    if (Number.isFinite(n)) update(id, l => ({ ...l, amounts: l.amounts.map(a => Math.round(a * (1 + n / 100) * 100) / 100) }));
  };
  const tag = (l: BudgetLine) => {
    const md = modeOf(l);
    if (md === "driver") return driverLabel(l.driver!, names);
    if (md === "details") { const k = new Set(l.details!.map(d => d.kind)); return `${l.details!.length} ${k.size === 1 ? DETAIL_LABEL[[...k][0]!].toLowerCase() : "detail"} line${l.details!.length === 1 ? "" : "s"}`; }
    if (md === "spread") return `${money(l.spread!.annual)} a year, ${l.spread!.method === "history" ? "seasonal" : l.spread!.method === "manual" ? "manual %" : "even"}`;
    return null;
  };
  const save = () => onSave(lines.map(l => ({ ...l, amounts: amountsOf(l.id) })));
  return <section>
    <div className="fpa-sub"><h2>Edit budget</h2>{view.canEdit ? <button type="button" className="co-btn co-btn-sm" disabled={!dirty || !!busy} onClick={save}>{busy === "budget" ? "Saving…" : dirty ? "Save budget" : "Saved"}</button> : null}</div>
    <p className="fpa-muted">Type amounts per month, or click an account name to calculate it: as a % of another account or total, from detail lines (vendors, payroll, units × rate), or as an annual amount spread by seasonality. Calculated lines show a tag and update as you edit.</p>
    {resolved.problems.length ? <div className="co-notice is-error" role="status">{resolved.problems.map(p => <div key={p.id + p.message}>{p.message}</div>)}</div> : null}
    <div className="fpa-scroll"><table className="rp-table fpa-table fpa-grid fpa-firstcol">
      <thead><tr><th></th>{m.months.map(x => <th key={x} className="num">{ml(x)}</th>)}<th className="num">Total</th><th></th></tr></thead>
      <tbody>{CATS.map(c => {
        const ls = lines.filter(l => l.category === c);
        if (!ls.length) return null;
        const catTotal = Array.from({ length: 12 }, (_, j) => ls.reduce((s, l) => s + amountsOf(l.id)[j]!, 0));
        return <Fragment key={c}>
          <tr className="fpa-total"><td colSpan={15}>{CAT_LABEL[c]}</td></tr>
          {ls.map(l => { const calc = modeOf(l) !== "amounts", amts = amountsOf(l.id), t = tag(l), isOpen = open === l.id;
            return <Fragment key={l.id}>
              <tr className={isOpen ? "fb-open" : ""}>
                <td className="fpa-indent" title={l.name}><button type="button" className="fb-name" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : l.id)}>
                  <span className="fb-caret">{isOpen ? "▾" : "▸"}</span>{l.name}</button>{t ? <span className="fb-tag">{t}</span> : null}</td>
                {amts.map((a, j) => <td key={j} className={calc ? "num fb-calc" : ""}>{calc ? money(a)
                  : <input type="number" step="1" value={l.amounts[j]} disabled={!view.canEdit} aria-label={`${l.name} ${ml(m.months[j]!)}`} onChange={(e) => setCell(l.id, j, num(e.target.value))} />}</td>)}
                <td className="num">{money(sum(amts))}</td>
                <td>{view.canEdit && !calc ? <button type="button" className="rp-linkbtn" onClick={() => scale(l.id)} title="Scale this line by a %">%</button> : null}</td>
              </tr>
              {isOpen ? <tr className="fb-editor-row"><td colSpan={15}>
                <LineEditor line={l} lines={lines} months={m.months} history={m.history} amounts={amts} money={money} canEdit={view.canEdit}
                  onChange={(nl) => update(l.id, () => nl)} seedVendors={seedVendors} />
              </td></tr> : null}
            </Fragment>; })}
          <tr className="fb-cattotal"><td>Total {CAT_LABEL[c]!.toLowerCase()}</td>{catTotal.map((v, j) => <td key={j} className="num">{money(v)}</td>)}<td className="num">{money(sum(catTotal))}</td><td></td></tr>
        </Fragment>;
      })}</tbody>
    </table></div>
  </section>;
}

function LineEditor({ line, lines, months, history, amounts, money, canEdit, onChange, seedVendors }: { line: BudgetLine; lines: BudgetLine[]; months: string[];
  history: NonNullable<FpaView["model"]>["history"]; amounts: number[]; money: (v: number | null) => string; canEdit: boolean;
  onChange: (l: BudgetLine) => void; seedVendors: (accountId: string) => Promise<DetailLine[] | string> }) {
  const mode = modeOf(line);
  const [seeding, setSeeding] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const strip = (l: BudgetLine): BudgetLine => { const { driver: _d, details: _x, spread: _s, ...rest } = l; void _d; void _x; void _s; return rest; };
  const setMode = (md: Mode) => {
    setNote(null);
    const base = strip(line);
    if (md === "amounts") onChange({ ...base, amounts: [...amounts] }); // keep the current numbers as typed amounts
    else if (md === "driver") {
      const firstRev = lines.find(x => x.category === "Income" && x.id !== line.id);
      const b: BaseRef = line.category === "Income" || !firstRev ? { kind: "total", total: line.category === "Income" ? "opex" : "revenue" } : { kind: "total", total: "revenue" };
      const s = suggestRatio(history, line.id, b, 0);
      onChange({ ...base, driver: { base: b, pct: s?.pct ?? 0, lagMonths: 0 } });
    }
    else if (md === "details") onChange({ ...base, details: [{ id: newId("d"), kind: "custom", label: "", amounts: [...amounts] }] });
    else onChange({ ...base, spread: { annual: Math.round(sum(amounts) * 100) / 100, method: "history" } });
  };
  const dis = !canEdit;
  return <div className="fb-editor">
    <div className="fb-modes" role="radiogroup" aria-label={`How ${line.name} is budgeted`}>
      {([["amounts", "Typed amounts"], ["driver", "% of another account or total"], ["details", "Detail lines"], ["spread", "Annual amount, spread by month"]] as [Mode, string][]).map(([k, lbl]) =>
        <label key={k} className={`fb-mode${mode === k ? " is-on" : ""}`}><input type="radio" name={`mode-${line.id}`} checked={mode === k} disabled={dis} onChange={() => setMode(k)} /> {lbl}</label>)}
    </div>
    {mode === "amounts" ? <p className="fpa-muted">Type each month in the grid above.</p> : null}
    {mode === "driver" ? <DriverEditor line={line} lines={lines} history={history} disabled={dis} onChange={(dr) => onChange({ ...line, driver: dr })} /> : null}
    {mode === "details" ? <DetailsEditor line={line} months={months} money={money} disabled={dis} onChange={(details) => onChange({ ...line, details })}
      seeding={seeding} note={note} onSeed={async () => {
        setSeeding(true); setNote(null);
        const r = await seedVendors(line.id); setSeeding(false);
        if (typeof r === "string") { setNote(r); return; }
        if (!r.length) { setNote("QuickBooks shows no spend on this account last year."); return; }
        const keep = (line.details ?? []).filter(d => d.kind !== "vendor" && !(d.kind === "custom" && !d.label && sum(d.amounts) === sum(amounts)));
        onChange({ ...line, details: [...keep, ...r] });
        setNote(`Added ${r.length} vendor line${r.length === 1 ? "" : "s"} from last year's spend. Adjust them, then save the budget.`);
      }} /> : null}
    {mode === "spread" ? <SpreadEditor line={line} months={months} amounts={amounts} history={history} money={money} disabled={dis} onChange={(sp) => onChange({ ...line, spread: sp })} /> : null}
  </div>;
}

function DriverEditor({ line, lines, history, disabled, onChange }: { line: BudgetLine; lines: BudgetLine[]; history: NonNullable<FpaView["model"]>["history"];
  disabled: boolean; onChange: (d: AccountDriver) => void }) {
  const dr = line.driver!;
  const key = dr.base.kind === "total" ? `t:${dr.base.total}` : `a:${dr.base.id}`;
  const parse = (k: string): BaseRef => (k.startsWith("t:") ? { kind: "total", total: k.slice(2) as TotalKey } : { kind: "account", id: k.slice(2) });
  const sug = suggestRatio(history, line.id, dr.base, dr.lagMonths);
  const totals = (Object.keys(TOTAL_LABEL) as TotalKey[]).filter(t => totalAllowed(line.category, t));
  return <div className="rp-form fb-driver">
    <label className="rp-field">{line.name} =<span className="fb-inline">
      <input type="number" step="0.1" value={dr.pct} disabled={disabled} onChange={(e) => onChange({ ...dr, pct: num(e.target.value) })} aria-label="Percent" /> % of</span></label>
    <label className="rp-field">Based on<select value={key} disabled={disabled} onChange={(e) => onChange({ ...dr, base: parse(e.target.value) })}>
      <optgroup label="Totals">{totals.map(t => <option key={t} value={`t:${t}`}>{TOTAL_LABEL[t]}</option>)}</optgroup>
      {CATS.map(c => { const opts = lines.filter(l => l.category === c && l.id !== line.id); return opts.length ? <optgroup key={c} label={CAT_LABEL[c]}>{opts.map(l => <option key={l.id} value={`a:${l.id}`}>{l.name}</option>)}</optgroup> : null; })}
    </select></label>
    <label className="rp-field">Timing<select value={dr.lagMonths} disabled={disabled} onChange={(e) => onChange({ ...dr, lagMonths: Number(e.target.value) })}>
      <option value={0}>Same month</option>{Array.from({ length: 6 }, (_, i) => i + 1).map(i => <option key={i} value={i}>{i} month{i > 1 ? "s" : ""} later</option>)}</select></label>
    <div className="fb-suggest">{sug ? <>Last {sug.months} months: <strong>{sug.pct}%</strong> {!disabled && sug.pct !== dr.pct ? <button type="button" className="rp-linkbtn" onClick={() => onChange({ ...dr, pct: sug.pct })}>Use {sug.pct}%</button> : null}</>
      : <span className="fpa-muted">No history to suggest a ratio.</span>}</div>
    {dr.lagMonths ? <p className="fpa-muted fb-full">The first {dr.lagMonths} month{dr.lagMonths > 1 ? "s use" : " uses"} last year's actuals for the base.</p> : null}
  </div>;
}

function DetailsEditor({ line, months, money, disabled, onChange, onSeed, seeding, note }: { line: BudgetLine; months: string[]; money: (v: number | null) => string; disabled: boolean;
  onChange: (d: DetailLine[]) => void; onSeed: () => void; seeding: boolean; note: string | null }) {
  const ds = line.details ?? [];
  const set = (id: string, patch: Partial<DetailLine>) => onChange(ds.map(d => (d.id === id ? { ...d, ...patch } as DetailLine : d)));
  const add = (kind: DetailLine["kind"]) => {
    const d: DetailLine = kind === "payroll" ? { id: newId("d"), kind, label: "", headcount: 1, annualSalary: 0, startMonth: 0, endMonth: 11, raisePct: 0, raiseMonth: null, burdenPct: 10 }
      : kind === "units" ? { id: newId("d"), kind, label: "", units: Array(12).fill(0), rate: 0 } : { id: newId("d"), kind, label: "", amounts: Array(12).fill(0) };
    onChange([...ds, d]);
  };
  const mo = (i: number) => ml(months[i]!);
  const monthSel = (v: number, f: (n: number) => void, label: string) => <select value={v} disabled={disabled} aria-label={label} onChange={(e) => f(Number(e.target.value))}>{months.map((x, i) => <option key={x} value={i}>{ml(x)}</option>)}</select>;
  return <div className="fb-details">
    <div className="fpa-scroll"><table className="rp-table fpa-table fpa-grid fb-dtable">
      <thead><tr><th>Type</th><th>Name / description</th><th></th>{months.map(x => <th key={x} className="num">{ml(x)}</th>)}<th className="num">Total</th><th></th></tr></thead>
      <tbody>{ds.map(d => {
        const a = detailAmounts(d);
        return <Fragment key={d.id}>
          <tr>
            <td><span className="fb-kind">{DETAIL_LABEL[d.kind]}</span></td>
            <td><input className="fb-label" value={d.label} disabled={disabled} maxLength={120} placeholder={d.kind === "payroll" ? "Name or title" : d.kind === "vendor" ? "Vendor" : d.kind === "units" ? "Item or unit" : "Description"}
              onChange={(e) => set(d.id, { label: e.target.value })} aria-label="Name" /></td>
            <td className="fb-sub">{d.kind === "units" ? "Units" : d.kind === "payroll" ? "Cost" : ""}</td>
            {d.kind === "vendor" || d.kind === "custom" ? d.amounts.map((v, j) => <td key={j}><input type="number" value={v} disabled={disabled} aria-label={`${d.label} ${mo(j)}`}
                onChange={(e) => set(d.id, { amounts: d.amounts.map((x, q) => (q === j ? num(e.target.value) : x)) })} /></td>)
              : d.kind === "units" ? d.units.map((v, j) => <td key={j}><input type="number" value={v} disabled={disabled} aria-label={`${d.label} units ${mo(j)}`}
                onChange={(e) => set(d.id, { units: d.units.map((x, q) => (q === j ? num(e.target.value) : x)) })} /></td>)
              : a.map((v, j) => <td key={j} className="num fb-calc">{money(v)}</td>)}
            <td className="num">{money(sum(a))}</td>
            <td>{disabled ? null : <button type="button" className="rp-linkbtn" onClick={() => onChange(ds.filter(x => x.id !== d.id))} aria-label={`Remove ${d.label || "line"}`}>Remove</button>}</td>
          </tr>
          {d.kind === "units" ? <tr className="fb-params"><td></td><td colSpan={months.length + 4}><label>Rate per unit <input type="number" step="0.01" value={d.rate} disabled={disabled} onChange={(e) => set(d.id, { rate: num(e.target.value) })} /></label>
            <span className="fpa-muted">Amount = units × rate: {a.map(money).slice(0, 3).join(", ")}…</span></td></tr> : null}
          {d.kind === "payroll" ? <tr className="fb-params"><td></td><td colSpan={months.length + 4}>
            <label>Headcount <input type="number" step="1" min={0} value={d.headcount} disabled={disabled} onChange={(e) => set(d.id, { headcount: num(e.target.value) })} /></label>
            <label>Annual salary <input type="number" step="1000" value={d.annualSalary} disabled={disabled} onChange={(e) => set(d.id, { annualSalary: num(e.target.value) })} /></label>
            <label>From {monthSel(d.startMonth, n => set(d.id, { startMonth: n, endMonth: Math.max(n, d.endMonth) }), "Start month")}</label>
            <label>to {monthSel(d.endMonth, n => set(d.id, { endMonth: Math.max(n, d.startMonth) }), "End month")}</label>
            <label>Raise <input type="number" step="0.5" value={d.raisePct} disabled={disabled} onChange={(e) => set(d.id, { raisePct: num(e.target.value) })} />% from <select value={d.raiseMonth ?? ""} disabled={disabled} aria-label="Raise month"
              onChange={(e) => set(d.id, { raiseMonth: e.target.value === "" ? null : Number(e.target.value) })}><option value="">no raise</option>{months.map((x, i) => <option key={x} value={i}>{ml(x)}</option>)}</select></label>
            <label>Employer taxes &amp; benefits <input type="number" step="0.5" value={d.burdenPct} disabled={disabled} onChange={(e) => set(d.id, { burdenPct: num(e.target.value) })} />%</label>
          </td></tr> : null}
        </Fragment>; })}
        <tr className="fpa-total"><td colSpan={3}>Total {line.name}</td>{Array.from({ length: 12 }, (_, j) => <td key={j} className="num">{money(ds.reduce((s, d) => s + detailAmounts(d)[j]!, 0))}</td>)}
          <td className="num">{money(ds.reduce((s, d) => s + sum(detailAmounts(d)), 0))}</td><td></td></tr>
      </tbody></table></div>
    {disabled ? null : <div className="fpa-row fb-add">
      <button type="button" className="co-btn co-btn-sm co-btn-quiet" onClick={() => add("vendor")}>+ Vendor</button>
      <button type="button" className="co-btn co-btn-sm co-btn-quiet" onClick={() => add("payroll")}>+ Payroll (person or title)</button>
      <button type="button" className="co-btn co-btn-sm co-btn-quiet" onClick={() => add("units")}>+ Units × rate</button>
      <button type="button" className="co-btn co-btn-sm co-btn-quiet" onClick={() => add("custom")}>+ Other line</button>
      {/^\d+$/.test(line.id) ? <button type="button" className="co-btn co-btn-sm co-btn-quiet" disabled={seeding} onClick={onSeed}>{seeding ? "Reading QuickBooks…" : "Seed vendors from last year"}</button> : null}
    </div>}
    {note ? <p className="fpa-muted" role="status">{note}</p> : null}
  </div>;
}

function SpreadEditor({ line, months, amounts, history, money, disabled, onChange }: { line: BudgetLine; months: string[]; amounts: number[];
  history: NonNullable<FpaView["model"]>["history"]; money: (v: number | null) => string; disabled: boolean; onChange: (s: NonNullable<BudgetLine["spread"]>) => void }) {
  const sp = line.spread!;
  const hw = historyWeights(history, line.id, months);
  const w = sp.weights ?? (hw ? hw.map(x => Math.round(x * 1000) / 10) : Array(12).fill(Math.round(1000 / 12) / 10));
  const wsum = Math.round(w.reduce((a, b) => a + b, 0) * 10) / 10;
  return <div className="fb-spread">
    <div className="rp-form">
      <label className="rp-field">Annual amount<input type="number" step="100" value={sp.annual} disabled={disabled} onChange={(e) => onChange({ ...sp, annual: num(e.target.value) })} /></label>
      <label className="rp-field">Spread<select value={sp.method} disabled={disabled} onChange={(e) => { const method = e.target.value as SpreadMethod; onChange({ ...sp, method, weights: method === "manual" ? w : sp.weights }); }}>
        {(Object.keys(SPREAD_LABEL) as SpreadMethod[]).map(k => <option key={k} value={k}>{SPREAD_LABEL[k]}</option>)}</select></label>
      {sp.method === "history" ? <span className="fpa-muted">{hw ? "Each month gets the share it had over the last 12 closed months (matched by calendar month)." : "No activity in the last 12 months, so it is spread evenly."}</span> : null}
    </div>
    {sp.method === "manual" ? <div className="fpa-scroll"><table className="rp-table fpa-table fpa-grid">
      <thead><tr><th></th>{months.map(x => <th key={x} className="num">{ml(x)}</th>)}<th className="num">Total</th></tr></thead>
      <tbody><tr><td>% of year</td>{w.map((v, j) => <td key={j}><input type="number" step="0.1" min={0} value={v} disabled={disabled} aria-label={`${ml(months[j]!)} %`}
        onChange={(e) => onChange({ ...sp, weights: w.map((x, q) => (q === j ? Math.max(0, num(e.target.value)) : x)) })} /></td>)}
        <td className={`num ${Math.abs(wsum - 100) > 0.05 ? "fpa-bad" : ""}`}>{wsum}%</td></tr></tbody></table>
      {Math.abs(wsum - 100) > 0.05 ? <p className="fpa-muted">The %s add up to {wsum}%; they are scaled to 100% when applied.</p> : null}
      {!disabled && hw ? <button type="button" className="rp-linkbtn" onClick={() => onChange({ ...sp, weights: hw.map(x => Math.round(x * 1000) / 10) })}>Start from last 12 months' pattern</button> : null}
    </div> : null}
    <p className="fpa-muted">Result: {amounts.map((a, j) => `${ml(months[j]!)} ${money(a)}`).slice(0, 4).join(" · ")} …</p>
  </div>;
}
