// Generic flattener for QuickBooks Online report JSON (Header / Columns / Rows).
// Works for ProfitAndLoss, BalanceSheet, CashFlow, AgedReceivables and
// AgedPayables, with or without summarize_column_by. Pure: no I/O.

export type ReportColumn = { title: string; type: string; startDate: string | null; endDate: string | null };
export type ReportRow = {
  kind: "header" | "data" | "summary";
  depth: number;
  label: string;
  values: (number | null)[];   // one per money column (the label column is excluded)
  group: string | null;        // QBO section group, e.g. "Income", "BankAccounts", "NetIncome"
};
export type ReportTable = {
  name: string; basis: string | null; currency: string | null;
  startPeriod: string | null; endPeriod: string | null; generatedAt: string | null;
  columns: ReportColumn[];     // money columns only
  rows: ReportRow[];
  noData: boolean;
};

const record = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const str = (x: unknown) => (typeof x === "string" ? x : null);

export class ReportShapeError extends Error {
  constructor(report: string) { super(`QuickBooks returned an unexpected ${report} report layout.`); this.name = "ReportShapeError"; }
}

function num(value: unknown): number | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const n = Number(value.replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

export function flattenReport(payload: unknown, expectedName: string): ReportTable {
  if (!record(payload) || !record(payload.Header)) throw new ReportShapeError(expectedName);
  const h = payload.Header;
  if (h.ReportName !== expectedName) throw new ReportShapeError(expectedName);
  const noData = Array.isArray(h.Option) && h.Option.some(o => record(o) && o.Name === "NoReportData" && o.Value === "true");
  const rawColumns = record(payload.Columns) && Array.isArray(payload.Columns.Column) ? payload.Columns.Column : [];
  const allColumns: ReportColumn[] = rawColumns.map(c => {
    const meta = record(c) && Array.isArray(c.MetaData) ? c.MetaData : [];
    const m = (name: string) => str(meta.find(x => record(x) && x.Name === name && typeof x.Value === "string")?.Value);
    return { title: record(c) ? str(c.ColTitle) ?? "" : "", type: record(c) ? str(c.ColType) ?? "" : "", startDate: m("StartDate"), endDate: m("EndDate") };
  });
  // The first column is always the row label (Account / Customer / Vendor).
  const columns = allColumns.slice(1);
  const width = columns.length;
  const rows: ReportRow[] = [];
  let guard = 0;
  const cells = (colData: unknown): { label: string; values: (number | null)[] } => {
    const list = Array.isArray(colData) ? colData : [];
    const label = record(list[0]) ? str(list[0].value) ?? "" : "";
    const values: (number | null)[] = [];
    for (let i = 1; i <= width; i++) values.push(record(list[i]) ? num(list[i]!.value) : null);
    return { label, values };
  };
  const visit = (input: unknown, depth: number) => {
    if (!Array.isArray(input)) return;
    if (depth > 40) throw new ReportShapeError(expectedName);
    for (const row of input) {
      if (!record(row) || ++guard > 200_000) throw new ReportShapeError(expectedName);
      const group = str(row.group);
      if (row.type === "Data" || (!row.type && row.ColData)) {
        rows.push({ kind: "data", depth, group, ...cells(row.ColData) });
        continue;
      }
      if (record(row.Header)) {
        const c = cells(row.Header.ColData);
        rows.push({ kind: "header", depth, group, ...c });
      }
      if (record(row.Rows)) visit(row.Rows.Row, depth + 1);
      if (record(row.Summary)) {
        const c = cells(row.Summary.ColData);
        rows.push({ kind: "summary", depth, group, ...c });
      }
    }
  };
  visit(record(payload.Rows) ? payload.Rows.Row : [], 0);
  return {
    name: expectedName, basis: str(h.ReportBasis), currency: str(h.Currency),
    startPeriod: str(h.StartPeriod), endPeriod: str(h.EndPeriod), generatedAt: str(h.Time),
    columns, rows, noData,
  };
}

/** Index of the money column for a period ending on `endDate`; falls back to the last non-Total column. */
export function columnFor(table: ReportTable, endDate: string): number {
  const exact = table.columns.findIndex(c => c.endDate === endDate);
  if (exact >= 0) return exact;
  for (let i = table.columns.length - 1; i >= 0; i--) if (!/^total$/i.test(table.columns[i]!.title)) return i;
  return table.columns.length - 1;
}
export function totalColumn(table: ReportTable): number {
  const i = table.columns.findIndex(c => /^total$/i.test(c.title));
  return i >= 0 ? i : table.columns.length - 1;
}

/** Summary value of a QBO section group (e.g. "BankAccounts") in a column; null when absent. */
export function groupTotal(table: ReportTable, group: string, column: number): number | null {
  const row = table.rows.find(r => r.kind === "summary" && r.group === group);
  if (row) return row.values[column] ?? null;
  // Single-line sections (e.g. NetIncome on some reports) come back as a data row with a group.
  const data = table.rows.find(r => r.kind === "data" && r.group === group);
  return data ? data.values[column] ?? null : null;
}
