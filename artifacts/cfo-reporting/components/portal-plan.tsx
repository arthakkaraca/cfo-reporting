"use client";
import { useMemo, useState } from "react";
import type { FpaPayload } from "@/lib/fpa/output";
import { aggregate, buildColumns, type Column } from "@/lib/fpa/columns";
import { LineChart } from "./mini-charts";

const CATS = ["Income", "COGS", "Expenses", "OtherIncome", "OtherExpenses"];
const CAT_LABEL: Record<string, string> = { Income: "Revenue", COGS: "Cost of goods sold", Expenses: "Operating expenses", OtherIncome: "Other income", OtherExpenses: "Other expenses" };
const ml = (m: string) => `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m.slice(5, 7)) - 1]} ${m.slice(2, 4)}`;
type Opts = { month: boolean; quarter: boolean; annual: boolean; accounts: boolean };

function Toggles({ v, set, accountsOnly }: { v: Opts; set: (v: Opts) => void; accountsOnly?: boolean }) {
  const box = (k: keyof Opts, label: string) => <label className="pp-check"><input type="checkbox" checked={v[k]} onChange={(e) => set({ ...v, [k]: e.target.checked })} /> {label}</label>;
  return <div className="pp-toggles" role="group" aria-label="Table view">
    {accountsOnly ? null : <>{box("month", "By month")}{box("quarter", "By quarter")}{box("annual", "Annual")}<span className="pp-sep" /></>}
    {box("accounts", "Show accounts")}</div>;
}

export default function PortalPlan({ plan, firmName }: { plan: { payload: FpaPayload; commentary: string | null; publishedAt: string }; firmName: string }) {
  const p = plan.payload;
  const money = (v: number | null | undefined) => (v === null || v === undefined ? "–" : new Intl.NumberFormat("en-US", { style: "currency",
    currency: /^[A-Z]{3}$/.test(p.currency) ? p.currency : "USD", maximumFractionDigits: 0 }).format(v));
  const [bvaAccounts, setBvaAccounts] = useState<Opts>({ month: false, quarter: false, annual: false, accounts: false });
  const [k, setK] = useState(0);
  const [opts, setOpts] = useState<Opts>({ month: true, quarter: false, annual: false, accounts: true });
  const s = p.scenarios[Math.min(k, Math.max(0, p.scenarios.length - 1))];
  const detailed = !!s && "opex" in (s.months[0] ?? {}); // plans published before account detail existed have totals only
  const cols = useMemo(() => (s ? buildColumns(s.months.map(x => x.month), p.fyStartMonth ?? 1, opts) : []), [s, p.fyStartMonth, opts]);
  const bvaRows = p.bva.filter(r => bvaAccounts.accounts || r.kind === "total");

  const cell = (c: Column, val: number, extra = "") => <td key={c.key} className={`pt-num${c.kind !== "month" ? " pp-agg" : ""} ${extra}`}>{money(val)}</td>;
  const flowRow = (label: string, vals: number[], cls = "", mode: "sum" | "first" | "last" = "sum") => <tr className={cls} key={label}>
    <th scope="row" className="pp-stick">{label}</th>{cols.map(c => { const v = aggregate(vals, c.idx, mode); return cell(c, v, label === "Closing cash" && v < 0 ? "pt-down" : ""); })}
    <td className="pt-num pp-agg">{money(aggregate(vals, vals.map((_, i) => i), mode))}</td></tr>;

  return <section className="pt-section">
    <div className="pt-section-head"><h2>Plan &amp; forecast, {p.fyLabel}</h2><span className="pt-meta">Published {new Date(plan.publishedAt).toLocaleDateString()}</span></div>
    {plan.commentary ? <div className="pt-card pt-note"><h2>Notes from {firmName}</h2><p>{plan.commentary}</p></div> : null}

    <div className="pt-section-head" style={{ marginTop: 14 }}><h3 className="pp-h3">Budget vs actual, year to date ({p.closedMonths} month{p.closedMonths === 1 ? "" : "s"})</h3>
      <Toggles v={bvaAccounts} set={setBvaAccounts} accountsOnly /></div>
    <div className="pt-table-wrap"><table className="pt-table pp-frozen"><tbody>
      <tr className="pt-row-header"><th className="pp-stick"></th><th>Actual</th><th>Budget</th><th>Variance</th><th>Variance %</th><th>Full-year budget</th></tr>
      {bvaRows.map(r => <tr key={r.key} className={r.kind === "total" ? "pt-row-total" : ""}>
        <th scope="row" className={`pp-stick${r.kind === "account" ? " pp-indent" : ""}`}>{r.label}</th>
        <td className="pt-num">{money(r.ytd.actual)}</td><td className="pt-num">{money(r.ytd.budget)}</td>
        <td className={`pt-num ${r.ytd.favorable === null ? "" : r.ytd.favorable ? "pt-up" : "pt-down"}`}>{r.ytd.variance === null ? "–" : `${r.ytd.favorable === null ? "" : r.ytd.favorable ? "▲ " : "▼ "}${money(r.ytd.variance)}`}</td>
        <td className="pt-num">{r.ytd.variancePct === null ? "–" : `${(r.ytd.variancePct * 100).toFixed(1)}%`}</td>
        <td className="pt-num">{money(r.fullYearBudget)}</td></tr>)}
    </tbody></table></div>
    <p className="pp-muted">▲ favorable · ▼ unfavorable: revenue above budget and costs below budget are favorable.</p>

    {s ? <>
      <div className="pt-tiles" style={{ marginTop: 14 }}>{p.scenarios.map(x => <div className="pt-tile" key={x.key}>
        <div className="pt-tile-label">{x.label} scenario, {ml(x.startMonth)} – {ml(x.endMonth)}</div>
        <div className="pt-tile-value">{money(x.totals.netIncome)}</div>
        <div className="pt-tile-sub">Net income · revenue {money(x.totals.revenue)}{x.totals.operatingIncome !== undefined ? ` · net operating income ${money(x.totals.operatingIncome)}` : ""}</div>
        <div className="pt-tile-sub">Ending cash {money(x.endingCash)} · runway {x.runwayMonths === null ? `beyond ${ml(x.endMonth)}` : `${x.runwayMonths} months`}</div>
      </div>)}</div>
      <div className="pt-charts">
        <LineChart title="Projected cash balance" labels={s.months.map(x => ml(x.month))} currency={p.currency} series={p.scenarios.map(x => ({ name: x.label, values: x.months.map(y => y.cash) }))} />
        <LineChart title="Projected revenue" labels={s.months.map(x => ml(x.month))} currency={p.currency} series={p.scenarios.map(x => ({ name: x.label, values: x.months.map(y => y.revenue) }))} />
      </div>

      {detailed ? <>
        <div className="pt-section-head" style={{ marginTop: 18 }}><h3 className="pp-h3">Forecast, {ml(s.startMonth)} – {ml(s.endMonth)}</h3>
          <div className="pt-tabs" role="tablist">{p.scenarios.map((x, i) => <button key={x.key} role="tab" aria-selected={i === k} className={i === k ? "is-on" : ""} onClick={() => setK(i)}>{x.label}</button>)}</div></div>
        <Toggles v={opts} set={setOpts} />
        <div className="pt-table-wrap"><table className="pt-table pp-frozen"><tbody>
          <tr className="pt-row-header"><th className="pp-stick"></th>{cols.map(c => <th key={c.key} className={c.kind !== "month" ? "pp-agg" : ""}>{c.label}</th>)}<th className="pp-agg">Period total</th></tr>
          {CATS.flatMap(cat => {
            const ls = (s.lines ?? []).filter(l => l.category === cat);
            const out = [];
            if (opts.accounts && ls.length) {
              out.push(<tr key={`h${cat}`} className="pt-row-section"><th scope="rowgroup" className="pp-stick">{CAT_LABEL[cat]}</th><td colSpan={cols.length + 1}></td></tr>);
              for (const l of ls) out.push(<tr key={`${cat}${l.name}`}><th scope="row" className="pp-stick pp-indent">{l.name}</th>
                {cols.map(c => cell(c, aggregate(l.values, c.idx, "sum")))}<td className="pt-num pp-agg">{money(l.values.reduce((a, b) => a + b, 0))}</td></tr>);
            }
            const m = s.months;
            if (cat === "Income") out.push(flowRow("Total revenue", m.map(x => x.revenue), "pt-row-total"));
            if (cat === "COGS") out.push(flowRow("Total cost of goods sold", m.map(x => x.cogs), "pt-row-total"), flowRow("Gross profit", m.map(x => x.grossProfit), "pt-row-total"));
            if (cat === "Expenses") out.push(flowRow("Total operating expenses", m.map(x => x.opex), "pt-row-total"), flowRow("Net operating income", m.map(x => x.operatingIncome), "pt-row-total"));
            if (cat === "OtherExpenses" && (s.lines ?? []).some(l => l.category === "OtherIncome" || l.category === "OtherExpenses")) out.push(flowRow("Other income (net)", m.map(x => x.otherNet), "pt-row-total"));
            return out;
          })}
          {flowRow("Net income", s.months.map(x => x.netIncome), "pt-row-total")}
        </tbody></table></div>

        <h3 className="pp-h3" style={{ marginTop: 18 }}>Projected cash flow, {s.label} scenario</h3>
        <div className="pt-table-wrap"><table className="pt-table pp-frozen"><tbody>
          <tr className="pt-row-header"><th className="pp-stick"></th>{cols.map(c => <th key={c.key} className={c.kind !== "month" ? "pp-agg" : ""}>{c.label}</th>)}<th className="pp-agg">Period total</th></tr>
          {flowRow("Opening cash", s.months.map(x => x.opening), "", "first")}
          {flowRow("Net income", s.months.map(x => x.netIncome))}
          {flowRow("Change in receivables", s.months.map(x => x.changeAr))}
          {flowRow("Change in payables", s.months.map(x => x.changeAp))}
          {flowRow("Cash from operations", s.months.map(x => x.operating), "pt-row-total")}
          {flowRow("Investing", s.months.map(x => x.investing))}
          {flowRow("Financing", s.months.map(x => x.financing))}
          {flowRow("Other one-off items", s.months.map(x => x.other))}
          {flowRow("Net change in cash", s.months.map(x => x.netChange), "pt-row-total")}
          {flowRow("Closing cash", s.months.map(x => x.cash), "pt-row-total", "last")}
        </tbody></table></div>
      </> : <p className="pp-muted">Ask {firmName} to republish the plan to see the forecast by account and the projected cash flow.</p>}
    </> : null}
  </section>;
}
