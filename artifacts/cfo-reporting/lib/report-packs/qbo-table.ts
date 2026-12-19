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

// ---- Period comparison (this year vs same dates last year) ----
// QBO's Reports API has no prior-year comparison columns, so two reports are
// fetched and merged row by row: accounts by QBO account ID, sections by their
// QBO group or parent-account ID. Rows found only last year are kept, placed at
// the end of their section, so nothing drops out of the comparison.
type RawRow = Record<string, unknown>;
const rawRows = (x: unknown): RawRow[] => (Array.isArray(x) ? x.filter(record) : []);
function cellsOf(colData: unknown): { label: string; id: string | null; value: number | null } {
  const list = Array.isArray(colData) ? colData : [];
  const first = record(list[0]) ? list[0] : {};
  return { label: str(first.value) ?? "", id: str(first.id), value: record(list[1]) ? num(list[1]!.value) : null };
}
function rowKey(row: RawRow): string {
  if (row.type === "Data" || (!row.type && row.ColData)) {
    const c = cellsOf(row.ColData);
    return c.id ? `id:${c.id}` : `label:${c.label}`;
  }
  if (typeof row.group === "string" && row.group) return `group:${row.group}`;
  const h = record(row.Header) ? cellsOf(row.Header.ColData) : null;
  return h?.id ? `id:${h.id}` : `label:${h?.label ?? ""}`;
}

export function compareReports(current: unknown, prior: unknown, expectedName: string, labels: { current: string; prior: string }): ReportTable {
  const cur = flattenReport(current, expectedName);
  flattenReport(prior, expectedName); // validates the prior report's shape
  for (const t of [current, prior]) {
    // Each side must be a single-period (summarize Total) report: label column + one amount.
    const cols = record(t) && record(t.Columns) && Array.isArray(t.Columns.Column) ? t.Columns.Column : [];
    if (cols.length > 2) throw new ReportShapeError(expectedName);
  }
  const rows: ReportRow[] = [];
  const compareValues = (c: number | null, p: number | null): (number | null)[] => {
    if (c === null && p === null) return [null, null, null, null];
    const change = (c ?? 0) - (p ?? 0);
    return [c, p, change, p ? change / Math.abs(p) : null];
  };
  let guard = 0;
  const merge = (curList: RawRow[], priorList: RawRow[], depth: number) => {
    if (depth > 40) throw new ReportShapeError(expectedName);
    const priorByKey = new Map<string, RawRow>();
    for (const p of priorList) if (!priorByKey.has(rowKey(p))) priorByKey.set(rowKey(p), p);
    const used = new Set<string>();
    const emit = (c: RawRow | null, p: RawRow | null) => {
      if (++guard > 200_000) throw new ReportShapeError(expectedName);
      const base = (c ?? p)!;
      const group = str(base.group);
      if (base.type === "Data" || (!base.type && base.ColData)) {
        const cc = c ? cellsOf(c.ColData) : null, pc = p ? cellsOf(p.ColData) : null;
        rows.push({ kind: "data", depth, group, label: (cc ?? pc)!.label, values: compareValues(cc?.value ?? null, pc?.value ?? null) });
        return;
      }
      const ch = c && record(c.Header) ? cellsOf(c.Header.ColData) : null, ph = p && record(p.Header) ? cellsOf(p.Header.ColData) : null;
      if (ch || ph) {
        // A parent account's own amount sits on its header; show it as a data row when present.
        const own = compareValues(ch?.value ?? null, ph?.value ?? null);
        rows.push({ kind: own.some(v => v !== null) ? "data" : "header", depth, group, label: (ch ?? ph)!.label, values: own });
      }
      merge(rawRows(c && record(c.Rows) ? c.Rows.Row : []), rawRows(p && record(p.Rows) ? p.Rows.Row : []), depth + 1);
      const cs = c && record(c.Summary) ? cellsOf(c.Summary.ColData) : null, ps = p && record(p.Summary) ? cellsOf(p.Summary.ColData) : null;
      if (cs || ps) rows.push({ kind: "summary", depth, group, label: (cs ?? ps)!.label, values: compareValues(cs?.value ?? null, ps?.value ?? null) });
    };
    for (const c of curList) {
      const k = rowKey(c), p = !used.has(k) ? priorByKey.get(k) ?? null : null;
      if (p) used.add(k);
      emit(c, p);
    }
    for (const p of priorList) { const k = rowKey(p); if (!used.has(k)) { used.add(k); emit(null, p); } }
  };
  const top = (x: unknown) => rawRows(record(x) && record(x.Rows) ? x.Rows.Row : []);
  merge(top(current), top(prior), 0);
  const col = (title: string): ReportColumn => ({ title, type: "Money", startDate: null, endDate: null });
  return { ...cur, columns: [col(labels.current), col(labels.prior), col("Change"), { ...col("Change %"), type: "Percent" }], rows, noData: cur.noData && !rows.length };
}
