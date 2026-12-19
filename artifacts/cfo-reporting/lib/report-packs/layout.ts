// Turns a fetched report pack into spreadsheet tabs (cells + styles). Pure: no I/O.
import type { Kpi, KpiFormat } from "./kpis";
import type { ReportTable } from "./qbo-table";
import type { ManagementRow } from "../financial/types";

export type CellFormat = KpiFormat | "text";
export type Cell = { v: string | number | null; f?: CellFormat };
export type RowStyle = "title" | "subtitle" | "header" | "section" | "total" | "normal" | "blank";
export type SheetRow = { style: RowStyle; cells: Cell[] };
export type SheetTab = { title: string; rows: SheetRow[]; widths: number[]; freezeRows: number };

export type ManagementSection = { name: string; rows: ManagementRow[] };
export type PackData = {
  companyName: string; month: string; monthLabel: string; basis: "Cash" | "Accrual"; currency: string;
  generatedAt: string; fiscalYearLabel: string;
  kpis: Kpi[];
  management: { templateName: string; sections: ManagementSection[] } | null;
  plByMonth: ReportTable; plYtdCompare: ReportTable; bsByMonth: ReportTable; bsCompare: ReportTable;
  cashFlow: ReportTable; ar: ReportTable; ap: ReportTable; budget: ReportTable | null;
  reconciliation: { period: string; qboNetIncome: string | null; mappedNetIncome: string; unmappedNetIncome: string; reconciled: boolean }[];
  unmappedAccounts: { name: string; current: string; ytd: string }[];
  warnings: string[];
};

const t = (v: string | null | undefined): Cell => ({ v: v ?? "", f: "text" });
const m = (v: number | null | undefined): Cell => ({ v: v ?? null, f: "money" });
const blank: SheetRow = { style: "blank", cells: [] };
const toNum = (v: string | null | undefined) => (v === null || v === undefined || v === "" ? null : Number(v));

function heading(data: PackData, report: string, period: string): SheetRow[] {
  return [
    { style: "title", cells: [t(`${data.companyName}: ${report}`)] },
    { style: "subtitle", cells: [t(`${period} · ${data.basis} basis · ${data.currency}`)] },
    blank,
  ];
}

/** A native QBO report as a tab, optionally with a computed change column. */
export function nativeTab(data: PackData, tabTitle: string, report: string, period: string, table: ReportTable,
  opts: { change?: { from: number; to: number; label: string } } = {}): SheetTab {
  const header: Cell[] = [t(""), ...table.columns.map(c => t(c.title))];
  if (opts.change) header.push(t(opts.change.label));
  const rows: SheetRow[] = [...heading(data, report, period), { style: "header", cells: header }];
  if (table.noData) rows.push({ style: "normal", cells: [t("No activity for this period.")] });
  for (const r of table.rows) {
    const label = `${"    ".repeat(r.depth)}${r.label}`;
    if (r.kind === "header") { rows.push({ style: "section", cells: [t(label)] }); continue; }
    const cells: Cell[] = [t(label), ...r.values.map((v, i) => ({ v, f: table.columns[i]?.type === "Percent" ? "percent" as const : "money" as const }))];
    if (opts.change) {
      const a = r.values[opts.change.from], b = r.values[opts.change.to];
      cells.push(m(a === null && b === null ? null : (b ?? 0) - (a ?? 0)));
    }
    rows.push({ style: r.kind === "summary" ? "total" : "normal", cells });
  }
  const cols = header.length;
  return { title: tabTitle, rows, widths: [320, ...Array(cols - 1).fill(120)], freezeRows: 4 };
}

export function summaryTab(data: PackData): SheetTab {
  const rows: SheetRow[] = [
    ...heading(data, "KPI Summary", data.monthLabel),
    { style: "header", cells: [t("KPI"), t("Value"), t("Comparison"), t("Compared with"), t("Notes")] },
  ];
  let section = "";
  for (const k of data.kpis) {
    if (k.section !== section) { section = k.section; rows.push({ style: "section", cells: [t(section)] }); }
    rows.push({ style: "normal", cells: [t(`    ${k.name}`), { v: k.value, f: k.format },
      k.compare === undefined ? t("") : { v: k.compare, f: k.format }, t(k.compareLabel ?? ""), t(k.note ?? (k.value === null ? "Not available from QuickBooks data" : ""))] });
  }
  if (data.warnings.length) {
    rows.push(blank, { style: "section", cells: [t("Check before sending")] });
    for (const w of data.warnings) rows.push({ style: "normal", cells: [t(`    ${w}`)] });
  }
  return { title: "KPI Summary", rows, widths: [320, 130, 130, 130, 360], freezeRows: 4 };
}

export function managementTab(data: PackData): SheetTab | null {
  if (!data.management || !data.management.sections.length) return null;
  const rows: SheetRow[] = [
    ...heading(data, `Management P&L (${data.management.templateName})`, data.monthLabel),
    { style: "header", cells: [t(""), t("Current month"), t("Prior month"), t("Change"), t("Same month last year"), t("Change"), t(`Fiscal YTD`)] },
  ];
  for (const section of data.management.sections) {
    rows.push({ style: "section", cells: [t(section.name)] });
    for (const r of section.rows) {
      const pct = !!r.percentage;
      const f: CellFormat = pct ? "percent" : "money";
      const val = (v: string | null) => { const x = toNum(v); return x === null ? null : pct ? x / 100 : x; };
      const cur = val(r.values.current), pm = val(r.values.priorMonth), py = val(r.values.priorYear), ytd = val(r.values.ytd);
      const diff = (a: number | null, b: number | null) => (a === null || b === null ? null : a - b);
      rows.push({ style: r.kind === "DETAIL" ? "normal" : "total", cells: [t(`${r.kind === "DETAIL" ? "    " : ""}${r.name}`),
        { v: cur, f }, { v: pm, f }, { v: diff(cur, pm), f }, { v: py, f }, { v: diff(cur, py), f }, { v: ytd, f }] });
    }
  }
  return { title: "Management P&L", rows, widths: [320, 130, 130, 120, 150, 120, 130], freezeRows: 4 };
}

export function notesTab(data: PackData): SheetTab {
  const rows: SheetRow[] = [
    ...heading(data, "Reconciliation & notes", data.monthLabel),
    { style: "header", cells: [t("Period"), t("QBO net income"), t("Mapped net income"), t("Unmapped activity"), t("Status")] },
    ...data.reconciliation.map(r => ({ style: "normal" as const, cells: [t(r.period), m(toNum(r.qboNetIncome)), m(toNum(r.mappedNetIncome)), m(toNum(r.unmappedNetIncome)), t(r.reconciled ? "Reconciled" : "Check")] })),
    blank,
  ];
  if (data.unmappedAccounts.length) {
    rows.push({ style: "section", cells: [t("Accounts with activity not mapped to the Management P&L")] },
      { style: "header", cells: [t("Account"), t("Current month"), t("Fiscal YTD")] },
      ...data.unmappedAccounts.map(a => ({ style: "normal" as const, cells: [t(a.name), m(toNum(a.current)), m(toNum(a.ytd))] })), blank);
  }
  rows.push(
    { style: "section", cells: [t("About this pack")] },
    { style: "normal", cells: [t("Generated"), t(data.generatedAt)] },
    { style: "normal", cells: [t("Source"), t("QuickBooks Online reports, pulled live when the pack was generated")] },
    { style: "normal", cells: [t("Accounting basis"), t(data.basis)] },
    { style: "normal", cells: [t("Fiscal year"), t(data.fiscalYearLabel)] },
  );
  return { title: "Notes", rows, widths: [320, 150, 150, 150, 120], freezeRows: 4 };
}

export type TabLabels = { ytdPeriod: string; ytdCompare: string; bsMonths: string; bsCompare: string; asOf: string };
/** Tab order agreed with the firm: statements first, supporting analysis after. */
export function buildTabs(data: PackData, labels: TabLabels): SheetTab[] {
  const tabs: (SheetTab | null)[] = [
    nativeTab(data, "Monthly P&L", "Profit and Loss by Month", labels.ytdPeriod, data.plByMonth),
    nativeTab(data, "YTD P&L vs PY", "Profit and Loss, Year to Date vs Prior Year", labels.ytdCompare, data.plYtdCompare),
    nativeTab(data, "Monthly Balance Sheet", "Balance Sheet by Month", labels.bsMonths, data.bsByMonth),
    nativeTab(data, "Balance Sheet vs PY", "Balance Sheet vs Same Date Prior Year", labels.bsCompare, data.bsCompare),
    nativeTab(data, "Cash Flow", "Statement of Cash Flows by Month", labels.ytdPeriod, data.cashFlow),
    nativeTab(data, "AR Aging", "Accounts Receivable Aging Summary", labels.asOf, data.ar),
    nativeTab(data, "AP Aging", "Accounts Payable Aging Summary", labels.asOf, data.ap),
    data.budget ? nativeTab(data, "Budget vs Actual YTD", "Budget vs Actuals, Year to Date", labels.ytdPeriod, data.budget) : null,
    summaryTab(data),
    managementTab(data),
    notesTab(data),
  ];
  return tabs.filter((x): x is SheetTab => !!x);
}
