// Branded executive analytics report as a PDF (US Letter, portrait). Pure: data in, bytes out.
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage, type PDFImage, type RGB } from "pdf-lib";
import type { AnalyticsView } from "./service";
import { NARRATIVE_TITLES, type NarrativeKey } from "./narrative";

type Data = NonNullable<AnalyticsView["data"]>;
type Drill = Data["revenueAccounts"];
export type AnalyticsPdfInput = {
  firmName: string; companyName: string; data: Data;
  logo: { bytes: Uint8Array; type: "png" | "jpg" } | null;
  summary: string; alertIndexes: number[] | null; // null = all alerts
  narrative: { key: NarrativeKey; text: string }[]; // edited text; blank sections are left out
  preparedOn: Date;
};

const W = 612, H = 792, M = 44, CW = W - 2 * M;
const hex = (h: string) => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);
const NAVY = hex("#0f2a44"), GREEN = hex("#2bb582"), INK = hex("#1f2a24"), MUTED = hex("#6b766d"), RULE = hex("#dfe3dc"), SOFT = hex("#f3f5f1");
const SERIES = [hex("#257de0"), hex("#f47230"), hex("#00b894")];
const SEV: Record<string, { c: RGB; l: string }> = { high: { c: hex("#c0392b"), l: "HIGH" }, medium: { c: hex("#d68a00"), l: "WATCH" }, info: { c: hex("#8b9aa8"), l: "NOTE" } };
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const ml = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]!.slice(0, 3)} ${m.slice(2, 4)}`;
const longMonth = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;

export async function buildAnalyticsPdf(input: AnalyticsPdfInput): Promise<Uint8Array> {
  const { data: d } = input;
  const doc = await PDFDocument.create();
  doc.setTitle(`${input.companyName} - Executive analytics - ${longMonth(d.lastClosedMonth)}`);
  doc.setAuthor(input.firmName); doc.setCreator(input.firmName); doc.setProducer("CFO Reporting");
  const font = await doc.embedFont(StandardFonts.Helvetica), bold = await doc.embedFont(StandardFonts.HelveticaBold);
  let logo: PDFImage | null = null;
  if (input.logo) { try { logo = input.logo.type === "png" ? await doc.embedPng(input.logo.bytes) : await doc.embedJpg(input.logo.bytes); } catch { logo = null; } }

  // Standard fonts are WinAnsi only: swap or drop characters they can't draw.
  const okChar = new Map<string, boolean>();
  const safe = (t: string) => Array.from(t.replace(/[\u2190-\u21ff\u25a0-\u25ff\u2600-\u27bf]/g, "").replace(/[≤]/g, "<=").replace(/[≥]/g, ">=").replace(/\s+/g, " "))
    .map(ch => { if (!okChar.has(ch)) { try { font.widthOfTextAtSize(ch, 10); okChar.set(ch, true); } catch { okChar.set(ch, false); } } return okChar.get(ch) ? ch : "?"; }).join("");
  const cur = /^[A-Z]{3}$/.test(d.currency) ? d.currency : "USD";
  const moneyF = new Intl.NumberFormat("en-US", { style: "currency", currency: cur, maximumFractionDigits: 0 });
  const money = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? "-" : moneyF.format(v));
  const compact = (v: number | null) => (v === null ? "-" : new Intl.NumberFormat("en-US", { style: "currency", currency: cur, notation: "compact", maximumFractionDigits: 1 }).format(v));
  const pct = (v: number | null | undefined, signed = false) => (v === null || v === undefined || !Number.isFinite(v) ? "-" : `${signed && v > 0 ? "+" : ""}${(v * 100).toFixed(1)}%`);
  const times = (v: number | null) => (v === null ? "-" : `${v.toFixed(2)}x`);
  const days = (v: number | null) => (v === null ? "-" : v.toFixed(0));

  // ---- page plumbing ----
  const pages: PDFPage[] = [];
  let page!: PDFPage, y = 0;
  const text = (t: string, x: number, yy: number, size = 9, f: PDFFont = font, color: RGB = INK) => page.drawText(safe(t), { x, y: yy, size, font: f, color });
  const width = (t: string, size = 9, f: PDFFont = font) => f.widthOfTextAtSize(safe(t), size);
  const right = (t: string, xr: number, yy: number, size = 9, f: PDFFont = font, color: RGB = INK) => text(t, xr - width(t, size, f), yy, size, f, color);
  const fit = (t: string, max: number, size: number, f: PDFFont = font) => { let s = safe(t); if (f.widthOfTextAtSize(s, size) <= max) return s; while (s.length > 1 && f.widthOfTextAtSize(`${s}...`, size) > max) s = s.slice(0, -1); return `${s}...`; };
  const wrap = (t: string, max: number, size: number, f: PDFFont = font) => {
    const out: string[] = [];
    for (const para of t.replace(/\r/g, "").split("\n")) {
      let line = "";
      for (const w of safe(para).split(" ")) { const next = line ? `${line} ${w}` : w; if (f.widthOfTextAtSize(next, size) > max && line) { out.push(line); line = w; } else line = next; }
      out.push(line);
    }
    return out;
  };
  const newPage = (first = false) => {
    page = doc.addPage([W, H]); pages.push(page);
    if (first) return;
    page.drawRectangle({ x: 0, y: H - 6, width: W, height: 6, color: NAVY });
    text(input.companyName, M, H - 30, 8, bold, MUTED); right(`Executive analytics · ${longMonth(d.lastClosedMonth)}`, W - M, H - 30, 8, font, MUTED);
    y = H - 54;
  };
  const ensure = (need: number) => { if (y - need < 60) newPage(); };
  const heading = (t: string, sub?: string) => {
    ensure(sub ? 60 : 46); y -= 8;
    text(t, M, y - 14, 14, bold, NAVY); y -= 20;
    page.drawRectangle({ x: M, y: y - 2, width: 28, height: 2, color: GREEN }); y -= 10;
    if (sub) { for (const l of wrap(sub, CW, 8)) { text(l, M, y - 8, 8, font, MUTED); y -= 11; } y -= 2; }
  };

  // ---- cover / page 1 ----
  newPage(true);
  page.drawRectangle({ x: 0, y: H - 118, width: W, height: 118, color: NAVY });
  let tx = M;
  if (logo) {
    const s = Math.min(150 / logo.width, 46 / logo.height), lw = logo.width * s, lh = logo.height * s;
    page.drawRectangle({ x: M - 8, y: H - 74 - 8, width: lw + 16, height: 46 + 16, color: rgb(1, 1, 1) });
    page.drawImage(logo, { x: M, y: H - 74 + (46 - lh) / 2, width: lw, height: lh }); tx = M + lw + 28;
  }
  text(input.firmName, tx, H - 46, 11, bold, rgb(1, 1, 1));
  text("Executive analytics report", tx, H - 64, 9, font, hex("#c9d6e3"));
  y = H - 150;
  text(input.companyName, M, y, 22, bold, NAVY); y -= 20;
  text(`${d.months.length} months through ${longMonth(d.lastClosedMonth)} · ${d.basis} basis · Prepared ${input.preparedOn.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })}`, M, y, 9, font, MUTED);
  y -= 22;

  if (input.summary.trim()) {
    heading("Executive summary");
    for (const l of wrap(input.summary.trim(), CW, 10)) { ensure(14); text(l, M, y - 10, 10); y -= 14; }
    y -= 6;
  }

  // Health score
  const h = d.health;
  heading("Financial health", "A weighted score from five checks on the QuickBooks figures. Each bar shows how that part scored.");
  ensure(186);
  const top = y;
  page.drawRectangle({ x: M, y: top - 176, width: 150, height: 176, color: SOFT });
  text("HEALTH SCORE", M + 14, top - 26, 8, bold, MUTED);
  const sc = h.score === null ? "-" : String(h.score);
  text(sc, M + 14, top - 86, 44, bold, NAVY); text("/100", M + 18 + width(sc, 44, bold), top - 86, 12, font, MUTED);
  const gradeColor = h.grade === "Strong" ? hex("#1d7a4c") : h.grade === "Stable" ? NAVY : h.grade === "Watch" ? hex("#9a6700") : h.grade === "At risk" ? hex("#a33b2b") : MUTED;
  text(h.grade ?? "Not enough data", M + 14, top - 112, 12, bold, gradeColor);
  let cy = top - 6; const cx = M + 168, cw = CW - 168;
  for (const c of h.components) {
    text(`${c.label} (${c.weight}%)`, cx, cy - 9, 9, bold); right(c.value, cx + cw, cy - 9, 9, bold);
    page.drawRectangle({ x: cx, y: cy - 20, width: cw, height: 5, color: RULE });
    if (c.score !== null) page.drawRectangle({ x: cx, y: cy - 20, width: Math.max(2, cw * c.score), height: 5, color: SERIES[0]! });
    text(fit(c.score === null ? `Not scored: not enough data. ${c.explain}` : c.explain, cw, 7), cx, cy - 29, 7, font, MUTED);
    cy -= 35;
  }
  y = Math.min(top - 184, cy) - 6;

  // Key figures
  const m = d.metrics, last = m[m.length - 1]!;
  const ttmGrowth = d.ttm && d.priorTtm && d.priorTtm.revenue ? (d.ttm.revenue - d.priorTtm.revenue) / Math.abs(d.priorTtm.revenue) : null;
  const tiles: [string, string, string][] = [
    ["Revenue, trailing 12 months", money(d.ttm?.revenue), ttmGrowth === null ? "" : `${pct(ttmGrowth, true)} vs prior 12 months`],
    ["Net income, trailing 12 months", money(d.ttm?.netIncome), `Net margin ${pct(d.ttm?.netMarginPct)}`],
    ["Gross margin, trailing 12 months", pct(d.ttm?.grossMarginPct), `${ml(last.month)}: ${pct(last.grossMarginPct)}`],
    ["Cash at month-end", money(last.cash), last.cashChange === null ? "" : `${last.cashChange >= 0 ? "+" : ""}${money(last.cashChange)} in ${ml(last.month)}`],
    ["Days sales outstanding", last.dsoDays === null ? "-" : `${last.dsoDays.toFixed(0)} days`, last.dpoDays === null ? "" : `Days payables ${last.dpoDays.toFixed(0)}`],
    ["Current ratio", times(last.currentRatio), last.quickRatio === null ? "" : `Quick ratio ${times(last.quickRatio)}`],
  ];
  heading("Key figures");
  const tw = (CW - 2 * 10) / 3;
  for (let r = 0; r < 2; r++) {
    ensure(62);
    for (let c = 0; c < 3; c++) {
      const t = tiles[r * 3 + c]!, x = M + c * (tw + 10);
      page.drawRectangle({ x, y: y - 56, width: tw, height: 56, borderColor: RULE, borderWidth: 0.8, color: rgb(1, 1, 1) });
      text(fit(t[0], tw - 20, 7.5), x + 10, y - 15, 7.5, font, MUTED);
      text(fit(t[1], tw - 20, 15, bold), x + 10, y - 34, 15, bold, INK);
      if (t[2]) text(fit(t[2], tw - 20, 7.5), x + 10, y - 47, 7.5, font, MUTED);
    }
    y -= 66;
  }

  // Results: P&L summary table + narrative
  const narr = input.narrative.filter(x => x.text.trim());
  if (d.pnl || narr.length) {
    newPage();
    heading(`Results for ${longMonth(d.lastClosedMonth)}`, d.pnl ? `Month compared with the same month last year; year to date covers ${d.pnl.ytdMonths} month${d.pnl.ytdMonths > 1 ? "s" : ""} from ${longMonth(d.pnl.ytdFrom)}, compared with the same months a year earlier.` : undefined);
    if (d.pnl) {
      const P = d.pnl, lw2 = 150, cw2 = (CW - lw2) / 6;
      const pyM = `${Number(P.month.slice(0, 4)) - 1}${P.month.slice(4)}`;
      const hdr = [ml(P.month), ml(pyM), "Change", "Year to date", "Prior YTD", "Change"];
      ensure(18 + P.lines.length * 16);
      page.drawRectangle({ x: M, y: y - 18, width: CW, height: 18, color: NAVY });
      hdr.forEach((hh, i) => right(hh, M + lw2 + (i + 1) * cw2 - 4, y - 12, 7.5, bold, rgb(1, 1, 1)));
      y -= 18;
      for (const l of P.lines) {
        const f = l.total ? bold : font;
        if (l.total) page.drawRectangle({ x: M, y: y - 16, width: CW, height: 16, color: SOFT });
        text(l.label, M + 4, y - 11, 8, f);
        const costLine = ["cogs", "opex", "otherExpenses"].includes(l.key);
        const chg = (a: number, b: number | null): [string, RGB] => { if (b === null) return ["-", MUTED]; const dd = a - b; const good = Math.abs(dd) < 0.5 ? null : costLine ? dd < 0 : dd > 0;
          return [`${dd > 0 ? "+" : ""}${money(dd)}`, good === null ? INK : good ? hex("#1d7a4c") : hex("#a33b2b")]; };
        const cells: [string, RGB][] = [[money(l.month), INK], [l.monthPy === null ? "-" : money(l.monthPy), MUTED], chg(l.month, l.monthPy), [money(l.ytd), INK], [l.ytdPy === null ? "-" : money(l.ytdPy), MUTED], chg(l.ytd, l.ytdPy)];
        cells.forEach(([v, c], i) => right(v, M + lw2 + (i + 1) * cw2 - 4, y - 11, 8, f, c));
        y -= 16;
      }
      y -= 10;
    }
    for (const n of narr) {
      const lines = wrap(n.text.trim(), CW, 9.5);
      ensure(30 + Math.min(lines.length, 3) * 13);
      text(NARRATIVE_TITLES[n.key], M, y - 12, 10.5, bold, NAVY); y -= 18;
      for (const l of lines) { ensure(13); text(l, M, y - 10, 9.5); y -= 13; }
      y -= 8;
    }
  }

  // Alerts
  const alerts = h.alerts.filter((_, i) => input.alertIndexes === null || input.alertIndexes.includes(i));
  heading("Alerts", alerts.length ? "Items worth attention, most serious first." : undefined);
  if (!alerts.length) { text("No alerts for this period.", M, y - 10, 9, font, MUTED); y -= 18; }
  for (const a of alerts) {
    const lines = wrap(a.detail, CW - 80, 8);
    const hgt = 22 + lines.length * 10;
    ensure(hgt + 6);
    const s = SEV[a.severity] ?? SEV.info!;
    page.drawRectangle({ x: M, y: y - hgt, width: CW, height: hgt, color: SOFT });
    page.drawRectangle({ x: M, y: y - hgt, width: 3, height: hgt, color: s.c });
    text(s.l, M + 12, y - 15, 7.5, bold, s.c);
    text(fit(a.title, CW - 80, 9.5, bold), M + 64, y - 15, 9.5, bold);
    lines.forEach((l, i) => text(l, M + 64, y - 27 - i * 10, 8, font, MUTED));
    y -= hgt + 6;
  }

  // ---- Trends ----
  const cwid = (CW - 16) / 2, chH = 190;
  if (y - (2 * chH + 90) < 60) newPage();
  heading("Trends", `Last ${m.length} months. Margins are shares of revenue; days metrics use trailing 12-month activity.`);
  const labels = m.map(x => ml(x.month));
  const chart = (x: number, yTop: number, w: number, hgt: number, title: string, series: { name: string; values: (number | null)[] }[], fmt: (v: number) => string) => {
    text(title, x, yTop - 10, 9.5, bold);
    let lx = x; // legend
    series.forEach((s, i) => { if (series.length < 2) return; page.drawRectangle({ x: lx, y: yTop - 24, width: 10, height: 2.5, color: SERIES[i]! }); text(s.name, lx + 13, yTop - 26, 7, font, MUTED); lx += 20 + width(s.name, 7); });
    const all = series.flatMap(s => s.values).filter((v): v is number => v !== null && Number.isFinite(v));
    const px = x + 44, pw = w - 50, pTop = yTop - 34, ph = hgt - 52, pBot = pTop - ph;
    if (!all.length) { text("No data", px, pBot + ph / 2, 8, font, MUTED); return; }
    let lo = Math.min(0, ...all), hi = Math.max(0, ...all); if (lo === hi) { hi = lo + 1; }
    const pad = (hi - lo) * 0.06; hi += pad; if (lo < 0) lo -= pad;
    const Y = (v: number) => pBot + ((v - lo) / (hi - lo)) * ph, X = (i: number) => px + (labels.length < 2 ? 0 : (i / (labels.length - 1)) * pw);
    for (let g = 0; g <= 3; g++) { const v = lo + ((hi - lo) * g) / 3, yy = Y(v); page.drawLine({ start: { x: px, y: yy }, end: { x: px + pw, y: yy }, thickness: 0.4, color: RULE }); right(fmt(v), px - 4, yy - 2.5, 6.5, font, MUTED); }
    if (lo < 0) page.drawLine({ start: { x: px, y: Y(0) }, end: { x: px + pw, y: Y(0) }, thickness: 0.8, color: MUTED });
    let leftEdge = Infinity; // place from the latest month backwards so the newest label always shows
    for (let i = labels.length - 1; i >= 0; i -= 3) { const l = labels[i]!, w2 = width(l, 6.5), lx2 = Math.min(Math.max(X(i) - w2 / 2, px), px + pw - w2);
      if (lx2 + w2 > leftEdge - 4) continue; text(l, lx2, pBot - 11, 6.5, font, MUTED); leftEdge = lx2; }
    series.forEach((s, si) => {
      let prev: { x: number; y: number } | null = null;
      s.values.forEach((v, i) => {
        if (v === null || !Number.isFinite(v)) { prev = null; return; }
        const pt = { x: X(i), y: Y(v) };
        if (prev) page.drawLine({ start: prev, end: pt, thickness: 1.6, color: SERIES[si]! });
        prev = pt;
      });
      const li = s.values.map((v, i) => (v === null ? -1 : i)).filter(i => i >= 0).pop();
      if (li !== undefined) page.drawCircle({ x: X(li), y: Y(s.values[li]!), size: 2.2, color: SERIES[si]! });
    });
  };
  const pctAxis = (v: number) => `${Math.round(v * 100)}%`, dayAxis = (v: number) => v.toFixed(0);
  ensure(2 * chH + 16); let rowTop = y;
  chart(M, rowTop, cwid, chH, "Revenue and net income", [{ name: "Revenue", values: m.map(x => x.revenue) }, { name: "Net income", values: m.map(x => x.netIncome) }], compact);
  chart(M + cwid + 16, rowTop, cwid, chH, "Margins", [{ name: "Gross", values: m.map(x => x.grossMarginPct) }, { name: "Operating", values: m.map(x => x.operatingMarginPct) }, { name: "Net", values: m.map(x => x.netMarginPct) }], pctAxis);
  rowTop -= chH + 16;
  chart(M, rowTop, cwid, chH, "Cash at month-end", [{ name: "Cash", values: m.map(x => x.cash) }], compact);
  chart(M + cwid + 16, rowTop, cwid, chH, "Days to collect and to pay", [{ name: "Days sales outstanding", values: m.map(x => x.dsoDays) }, { name: "Days payables outstanding", values: m.map(x => x.dpoDays) }], dayAxis);
  y = rowTop - chH - 6;

  // ---- Ratio table (last 12 months) ----
  const recent = m.slice(-12);
  const rows: [string, (x: Data["metrics"][number]) => number | null, (v: number | null) => string][] = [
    ["Revenue", x => x.revenue, compact], ["Growth vs same month last year", x => x.revenueYoYPct, v => pct(v, true)],
    ["Gross margin", x => x.grossMarginPct, v => pct(v)], ["Operating margin", x => x.operatingMarginPct, v => pct(v)], ["Net margin", x => x.netMarginPct, v => pct(v)],
    ["Net operating income", x => x.operatingIncome, compact], ["Net income", x => x.netIncome, compact], ["Cash", x => x.cash, compact],
    ["Current ratio", x => x.currentRatio, times], ["Quick ratio", x => x.quickRatio, times],
    ["Days sales outstanding", x => x.dsoDays, days], ["Days payables outstanding", x => x.dpoDays, days], ["Days inventory outstanding", x => x.dioDays, days],
    ["Cash conversion cycle (days)", x => x.cccDays, days], ["Debt to equity", x => x.debtToEquity, times],
  ];
  const shown = rows.filter(r => recent.some(x => r[1](x) !== null));
  newPage();
  heading("Ratios by month", "Last 12 months. Ratios use month-end balances; margins are shares of that month's revenue.");
  const lw = 132, colW = (CW - lw) / recent.length;
  ensure(16 + shown.length * 15);
  page.drawRectangle({ x: M, y: y - 16, width: CW, height: 16, color: NAVY });
  text("Metric", M + 4, y - 11, 7, bold, rgb(1, 1, 1));
  recent.forEach((x, i) => right(ml(x.month), M + lw + (i + 1) * colW - 3, y - 11, 6.5, bold, rgb(1, 1, 1)));
  y -= 16;
  shown.forEach((r, ri) => {
    if (ri % 2) page.drawRectangle({ x: M, y: y - 15, width: CW, height: 15, color: SOFT });
    text(fit(r[0], lw - 6, 7), M + 4, y - 10.5, 7);
    recent.forEach((x, i) => right(r[2](r[1](x)), M + lw + (i + 1) * colW - 3, y - 10.5, 6.5));
    y -= 15;
  });
  y -= 6;

  // ---- Drill-down tables ----
  const drill = (title: string, rowsIn: Drill | null, opts: { costs?: boolean; limit?: number; missing?: string; concentration?: boolean }) => {
    if (!rowsIn) { if (opts.missing) { heading(title); text(opts.missing, M, y - 10, 8.5, font, MUTED); y -= 18; } return; }
    const list = rowsIn.slice(0, opts.limit ?? 12);
    let sub = `Top ${list.length} of ${rowsIn.length}, last 12 months vs the 12 months before.${opts.costs ? " For costs, a decrease is favorable." : ""}`;
    if (opts.concentration && rowsIn.length) sub += ` Largest is ${pct(rowsIn[0]!.share)} of the total; top 5 are ${pct(rowsIn.slice(0, 5).reduce((s, r) => s + (r.share ?? 0), 0))}.`;
    heading(title, sub);
    const cols = [{ l: "Last 12 months", w: 78 }, { l: "Prior 12 months", w: 78 }, { l: "Change", w: 72 }, { l: "Change %", w: 52 }, { l: "Share", w: 44 }];
    const nameW = CW - cols.reduce((s, c) => s + c.w, 0);
    const head = () => { page.drawRectangle({ x: M, y: y - 16, width: CW, height: 16, color: NAVY }); text("Name", M + 4, y - 11, 7, bold, rgb(1, 1, 1));
      let xr = M + nameW; for (const c of cols) { xr += c.w; right(c.l, xr - 4, y - 11, 7, bold, rgb(1, 1, 1)); } y -= 16; };
    ensure(16 + 15 * Math.min(list.length, 4)); head();
    list.forEach((r, i) => {
      if (y - 15 < 60) { newPage(); head(); }
      if (i % 2) page.drawRectangle({ x: M, y: y - 15, width: CW, height: 15, color: SOFT });
      text(fit(r.name, nameW - 8, 7.5), M + 4, y - 10.5, 7.5);
      const good = r.change === 0 ? null : opts.costs ? r.change < 0 : r.change > 0;
      const vals: [string, RGB][] = [[money(r.last12), INK], [money(r.prior12), MUTED], [`${r.change > 0 ? "+" : ""}${money(r.change)}`, good === null ? INK : good ? hex("#1d7a4c") : hex("#a33b2b")], [pct(r.changePct, true), INK], [pct(r.share), INK]];
      let xr = M + nameW; vals.forEach(([v, c], k) => { xr += cols[k]!.w; right(v, xr - 4, y - 10.5, 7.5, font, c); });
      y -= 15;
    });
    y -= 8;
  };
  newPage();
  drill("Revenue by account", d.revenueAccounts, {});
  drill("Revenue by customer", d.customers, { limit: 10, concentration: true, missing: "QuickBooks did not return a sales-by-customer report for this company." });
  drill("Revenue by product or service", d.products, { limit: 10 });
  if (d.spikes.length) {
    heading(`Unusual spending in ${longMonth(d.lastClosedMonth)}`, "Accounts well above their average for the previous 6 months.");
    for (const s of d.spikes) { ensure(14); text(fit(`${s.name}: ${money(s.latest)} vs a 6-month average of ${money(s.average)} (+${money(s.increase)})`, CW, 8.5), M, y - 9, 8.5); y -= 13; }
    y -= 6;
  }
  drill("Costs and expenses by account", d.expenseAccounts, { costs: true, limit: 15 });
  drill("Spending by vendor", d.vendors, { costs: true, limit: 10 });

  // Footer on every page.
  pages.forEach((p, i) => {
    page = p;
    page.drawLine({ start: { x: M, y: 40 }, end: { x: W - M, y: 40 }, thickness: 0.5, color: RULE });
    text(fit(`Prepared by ${input.firmName} from QuickBooks Online data. Unaudited management information.`, CW - 70, 7), M, 28, 7, font, MUTED);
    right(`Page ${i + 1} of ${pages.length}`, W - M, 28, 7, font, MUTED);
  });
  return doc.save();
}

export function pdfFilename(companyName: string, month: string) {
  const base = companyName.normalize("NFKD").replace(/[^\p{L}\p{N} _.-]/gu, "").replace(/\s+/g, " ").trim().slice(0, 60) || "Company";
  return `${base} - Executive analytics ${month}.pdf`;
}
