// Drafts a plain-English results narrative from the analytics snapshot. Pure: no I/O.
// Month = last closed month vs the same month a year earlier; YTD = fiscal year to date vs the same months a year earlier.
import type { Category } from "../fpa/engine";
import type { AnalyticsSnapshot } from "./engine";

export type NarrativeKey = "revenue" | "cogs" | "opex" | "operatingIncome" | "other" | "netIncome";
export type NarrativeSection = { key: NarrativeKey; title: string; text: string };
export const NARRATIVE_TITLES: Record<NarrativeKey, string> = {
  revenue: "Revenue", cogs: "Cost of goods sold", opex: "Operating expenses",
  operatingIncome: "Net operating income", other: "Other income and expenses", netIncome: "Net income",
};
export type PnlLine = { key: string; label: string; total?: boolean; month: number; monthPy: number | null; ytd: number; ytdPy: number | null };
export type PnlSummary = { month: string; ytdFrom: string; ytdMonths: number; hasPriorYear: boolean; lines: PnlLine[] };

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthName = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;

function periods(s: AnalyticsSnapshot) {
  const n = s.months.length, last = n - 1;
  const lastMonthNum = Number(s.lastClosedMonth.slice(5, 7));
  const ytdMonths = ((lastMonthNum - s.fyStartMonth + 12) % 12) + 1;
  const ytdStart = Math.max(0, last - ytdMonths + 1);
  const hasPy = last - 12 >= 0 && last - 12 - (last - ytdStart) >= 0;
  return { last, ytdStart, ytdLen: last - ytdStart + 1, hasPy, py: last - 12, pyStart: ytdStart - 12 };
}

/** Month and fiscal YTD P&L summary with prior-year columns. */
export function pnlSummary(s: AnalyticsSnapshot): PnlSummary | null {
  if (!s.months.length) return null;
  const p = periods(s);
  const acct = (cats: Category[], idx: number[]) => s.accounts.filter(a => cats.includes(a.category)).reduce((sum, a) => sum + idx.reduce((x, i) => x + (a.values[i] ?? 0), 0), 0);
  const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, k) => a + k);
  const line = (key: string, label: string, get: (idx: number[]) => number, total = false): PnlLine => ({ key, label, total,
    month: get([p.last]), monthPy: p.last - 12 >= 0 ? get([p.last - 12]) : null,
    ytd: get(range(p.ytdStart, p.last)), ytdPy: p.hasPy ? get(range(p.pyStart, p.py)) : null });
  return { month: s.lastClosedMonth, ytdFrom: s.months[p.ytdStart]!, ytdMonths: p.ytdLen, hasPriorYear: p.hasPy, lines: [
    line("revenue", "Revenue", idx => acct(["Income"], idx)),
    line("cogs", "Cost of goods sold", idx => acct(["COGS"], idx)),
    line("grossProfit", "Gross profit", idx => acct(["Income"], idx) - acct(["COGS"], idx), true),
    line("opex", "Operating expenses", idx => acct(["Expenses"], idx)),
    line("operatingIncome", "Net operating income", idx => acct(["Income"], idx) - acct(["COGS", "Expenses"], idx), true),
    line("otherIncome", "Other income", idx => acct(["OtherIncome"], idx)),
    line("otherExpenses", "Other expenses", idx => acct(["OtherExpenses"], idx)),
    line("netIncome", "Net income", idx => acct(["Income", "OtherIncome"], idx) - acct(["COGS", "Expenses", "OtherExpenses"], idx), true),
  ] };
}

export function draftNarrative(s: AnalyticsSnapshot): NarrativeSection[] {
  const sum = pnlSummary(s);
  if (!sum) return [];
  const p = periods(s);
  const cur = /^[A-Z]{3}$/.test(s.currency) ? s.currency : "USD";
  const fmt = new Intl.NumberFormat("en-US", { style: "currency", currency: cur, maximumFractionDigits: 0 });
  const $ = (v: number) => fmt.format(Math.round(v));
  const abs$ = (v: number) => fmt.format(Math.abs(Math.round(v)));
  const pc = (v: number) => `${(Math.abs(v) * 100).toFixed(1)}%`;
  const share = (v: number, rev: number) => (rev ? `${((v / rev) * 100).toFixed(1)}% of revenue` : null);
  const L = (k: string) => sum.lines.find(l => l.key === k)!;
  const mName = monthName(s.lastClosedMonth), mPy = p.last - 12 >= 0 ? monthName(s.months[p.last - 12]!) : null;
  const ytdLabel = sum.ytdMonths === 12 ? "For the fiscal year" : `Year to date (${sum.ytdMonths} month${sum.ytdMonths > 1 ? "s" : ""} from ${monthName(sum.ytdFrom)})`;
  const rev = L("revenue");

  // "up 12.0% ($4,500)" / "down ..." / "unchanged"
  const move = (now: number, before: number | null) => {
    if (before === null) return null;
    const d = now - before;
    if (Math.abs(d) < 0.5) return "unchanged";
    const rel = before !== 0 ? ` ${pc(d / Math.abs(before))}` : "";
    return `${d > 0 ? "up" : "down"}${rel} (${abs$(d)})`;
  };
  // Largest account movements YTD vs prior YTD for the given categories.
  const drivers = (cats: Category[], costs: boolean, count = 3) => {
    if (!p.hasPy) return "";
    const rows = s.accounts.filter(a => cats.includes(a.category)).map(a => {
      let now = 0, before = 0;
      for (let i = p.ytdStart; i <= p.last; i++) now += a.values[i] ?? 0;
      for (let i = p.pyStart; i <= p.py; i++) before += a.values[i] ?? 0;
      return { name: a.name, d: now - before, before };
    }).filter(r => Math.abs(r.d) >= 1).sort((x, y) => Math.abs(y.d) - Math.abs(x.d)).slice(0, count);
    if (!rows.length) return "";
    const parts = rows.map(r => `${r.name} (${r.d > 0 ? "+" : "-"}${abs$(r.d)}${r.before ? `, ${r.d > 0 ? "+" : "-"}${pc(r.d / Math.abs(r.before))}` : ""})`);
    const verb = costs ? "The largest movements were in" : "The change came mainly from";
    return ` ${verb} ${parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts[0]}.`;
  };
  const largest = (cats: Category[], total: number, what: string) => {
    let best: { name: string; v: number } | null = null;
    const list = s.accounts.filter(x => cats.includes(x.category) && x.values.some((v, i) => i >= p.ytdStart && (v ?? 0) !== 0));
    if (list.length < 2) return "";
    for (const a of list) {
      let v = 0; for (let i = p.ytdStart; i <= p.last; i++) v += a.values[i] ?? 0;
      if (!best || v > best.v) best = { name: a.name, v };
    }
    return best && total > 0 && best.v > 0 ? ` The largest ${what} was ${best.name} at ${$(best.v)}, ${pc(best.v / total)} of the total.` : "";
  };
  const ytdSentence = (l: PnlLine, label: string, withShare = false) => {
    const sh = withShare ? share(l.ytd, rev.ytd) : null;
    const mv = move(l.ytd, l.ytdPy);
    return `${ytdLabel}, ${label} ${l.ytd < 0 && label.includes("income") ? "was a loss of " + abs$(l.ytd) : "totaled " + $(l.ytd)}${sh ? ` (${sh})` : ""}${mv ? `, ${mv} from the same period last year` : ""}.`;
  };
  const monthSentence = (l: PnlLine, label: string, withShare = false) => {
    const sh = withShare ? share(l.month, rev.month) : null;
    const mv = move(l.month, l.monthPy);
    return `${label[0]!.toUpperCase()}${label.slice(1)} for ${mName} ${label.endsWith("expenses") ? "were" : "was"} ${$(l.month)}${sh ? ` (${sh})` : ""}${mv && mPy ? `, ${mv} from ${mPy}` : ""}.`;
  };
  const marginTrend = (now: number | null, before: number | null, name: string) => {
    if (now === null || before === null) return now === null ? "" : ` ${name} was ${(now * 100).toFixed(1)}%.`;
    const d = (now - before) * 100;
    if (Math.abs(d) < 0.3) return ` ${name} held steady at ${(now * 100).toFixed(1)}%.`;
    return ` ${name} ${d > 0 ? "improved" : "declined"} to ${(now * 100).toFixed(1)}% from ${(before * 100).toFixed(1)}% (${d > 0 ? "+" : ""}${d.toFixed(1)} points).`;
  };
  const ratio = (a: number, b: number | null) => (b ? a / b : null);
  const out: NarrativeSection[] = [];

  // Revenue
  out.push({ key: "revenue", title: NARRATIVE_TITLES.revenue, text: `${monthSentence(rev, "revenue")} ${ytdSentence(rev, "revenue")}${drivers(["Income"], false)}${largest(["Income"], rev.ytd, "revenue source")}`.trim() });

  // COGS
  const cogs = L("cogs"), gp = L("grossProfit");
  if (cogs.ytd === 0 && (cogs.ytdPy ?? 0) === 0) out.push({ key: "cogs", title: NARRATIVE_TITLES.cogs, text: "No cost of goods sold is recorded in this period, so gross profit equals revenue." });
  else out.push({ key: "cogs", title: NARRATIVE_TITLES.cogs, text: `${monthSentence(cogs, "cost of goods sold", true)} ${ytdSentence(cogs, "cost of goods sold", true)}`
    + marginTrend(ratio(gp.ytd, rev.ytd), gp.ytdPy !== null && rev.ytdPy ? gp.ytdPy / rev.ytdPy : null, "Year-to-date gross margin") + drivers(["COGS"], true) });

  // Operating expenses
  const opex = L("opex");
  const opexRatioNow = ratio(opex.ytd, rev.ytd), opexRatioPy = opex.ytdPy !== null && rev.ytdPy ? opex.ytdPy / rev.ytdPy : null;
  let opexText = `${monthSentence(opex, "operating expenses", true)} ${ytdSentence(opex, "operating expenses", true)}`;
  if (opexRatioNow !== null && opexRatioPy !== null) {
    const d = (opexRatioNow - opexRatioPy) * 100;
    opexText += Math.abs(d) < 0.3 ? " As a share of revenue, operating expenses were in line with last year." : ` As a share of revenue they ${d < 0 ? "fell" : "rose"} by ${Math.abs(d).toFixed(1)} points, ${d < 0 ? "so costs grew slower than sales" : "so costs grew faster than sales"}.`;
  }
  out.push({ key: "opex", title: NARRATIVE_TITLES.opex, text: opexText + drivers(["Expenses"], true, 4) + largest(["Expenses"], opex.ytd, "expense") });

  // Net operating income
  const noi = L("operatingIncome");
  const noiMonth = noi.month < 0 ? `an operating loss of ${abs$(noi.month)}` : `${$(noi.month)}`;
  let noiText = `Net operating income (revenue less cost of goods sold and operating expenses) for ${mName} was ${noiMonth}`;
  if (rev.month) noiText += `, an operating margin of ${((noi.month / rev.month) * 100).toFixed(1)}%`;
  if (noi.monthPy !== null && mPy) noiText += `, compared with ${noi.monthPy < 0 ? `a loss of ${abs$(noi.monthPy)}` : $(noi.monthPy)} in ${mPy}`;
  noiText += `. ${ytdLabel}, net operating income was ${noi.ytd < 0 ? `a loss of ${abs$(noi.ytd)}` : $(noi.ytd)}`;
  if (noi.ytdPy !== null) noiText += ` against ${noi.ytdPy < 0 ? `a loss of ${abs$(noi.ytdPy)}` : $(noi.ytdPy)} last year`;
  noiText += ".";
  noiText += marginTrend(ratio(noi.ytd, rev.ytd), noi.ytdPy !== null && rev.ytdPy ? noi.ytdPy / rev.ytdPy : null, "Year-to-date operating margin");
  out.push({ key: "operatingIncome", title: NARRATIVE_TITLES.operatingIncome, text: noiText });

  // Other income and expenses
  const oi = L("otherIncome"), oe = L("otherExpenses");
  if (!oi.ytd && !oe.ytd && !(oi.ytdPy ?? 0) && !(oe.ytdPy ?? 0)) out.push({ key: "other", title: NARRATIVE_TITLES.other, text: "There was no other income or other expense in this period or the same period last year." });
  else {
    let t = `${ytdLabel}, other income was ${$(oi.ytd)}${oi.ytdPy !== null ? ` (last year ${$(oi.ytdPy)})` : ""} and other expenses were ${$(oe.ytd)}${oe.ytdPy !== null ? ` (last year ${$(oe.ytdPy)})` : ""}, a net ${oi.ytd - oe.ytd >= 0 ? "benefit" : "cost"} of ${abs$(oi.ytd - oe.ytd)} below operating income.`;
    t += ` In ${mName}, other income was ${$(oi.month)} and other expenses ${$(oe.month)}.`;
    t += drivers(["OtherIncome", "OtherExpenses"], true);
    out.push({ key: "other", title: NARRATIVE_TITLES.other, text: t });
  }

  // Net income with a YTD bridge
  const ni = L("netIncome");
  let niText = `The business ${ni.month < 0 ? `had a net loss of ${abs$(ni.month)}` : `earned net income of ${$(ni.month)}`} in ${mName}`;
  if (rev.month) niText += ` (net margin ${((ni.month / rev.month) * 100).toFixed(1)}%)`;
  if (ni.monthPy !== null && mPy) niText += `, compared with ${ni.monthPy < 0 ? `a loss of ${abs$(ni.monthPy)}` : $(ni.monthPy)} in ${mPy}`;
  niText += `. ${ytdLabel}, net ${ni.ytd < 0 ? `loss was ${abs$(ni.ytd)}` : `income was ${$(ni.ytd)}`}`;
  if (ni.ytdPy !== null) {
    niText += ` versus ${ni.ytdPy < 0 ? `a loss of ${abs$(ni.ytdPy)}` : $(ni.ytdPy)} last year, ${ni.ytd >= ni.ytdPy ? "an improvement" : "a decline"} of ${abs$(ni.ytd - ni.ytdPy)}.`;
    const parts = [
      { l: "revenue", d: rev.ytd - rev.ytdPy! }, { l: "cost of goods sold", d: -(cogs.ytd - cogs.ytdPy!) },
      { l: "operating expenses", d: -(opex.ytd - opex.ytdPy!) }, { l: "other income and expenses", d: (oi.ytd - oe.ytd) - (oi.ytdPy! - oe.ytdPy!) },
    ].filter(x => Math.abs(x.d) >= 1);
    if (parts.length) niText += ` By line: ${parts.map(x => `${x.l} ${x.d >= 0 ? "added" : "took away"} ${abs$(x.d)}`).join("; ")}.`;
  } else niText += ". A prior-year comparison needs at least 12 more months of history.";
  out.push({ key: "netIncome", title: NARRATIVE_TITLES.netIncome, text: niText });
  return out;
}
