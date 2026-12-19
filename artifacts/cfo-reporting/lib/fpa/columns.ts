// Column layout for forecast tables: months, fiscal-quarter totals and fiscal-year totals, in any combination. Pure.
export type ColumnKind = "month" | "quarter" | "year";
export type Column = { key: string; label: string; kind: ColumnKind; idx: number[] };
export type ColumnOptions = { month: boolean; quarter: boolean; annual: boolean };
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function fiscalPosition(month: string, fyStartMonth: number) {
  const y = Number(month.slice(0, 4)), m = Number(month.slice(5, 7));
  const fy = m >= fyStartMonth ? y : y - 1;
  const q = Math.floor(((m - fyStartMonth + 12) % 12) / 3) + 1;
  const fyName = fyStartMonth === 1 ? `FY${fy}` : `FY${String(fy).slice(2)}–${String(fy + 1).slice(2)}`;
  return { fy, q, fyName };
}

/** Months in order, with quarter/year total columns after the last month of each fiscal quarter/year in the range. */
export function buildColumns(months: string[], fyStartMonth: number, o: ColumnOptions): Column[] {
  const opts = o.month || o.quarter || o.annual ? o : { ...o, month: true };
  const cols: Column[] = [];
  let qIdx: number[] = [], yIdx: number[] = [];
  months.forEach((month, i) => {
    const here = fiscalPosition(month, fyStartMonth), next = months[i + 1] ? fiscalPosition(months[i + 1]!, fyStartMonth) : null;
    qIdx.push(i); yIdx.push(i);
    if (opts.month) cols.push({ key: month, label: `${MON[Number(month.slice(5, 7)) - 1]} ${month.slice(2, 4)}`, kind: "month", idx: [i] });
    if (opts.quarter && (!next || next.q !== here.q || next.fy !== here.fy)) {
      cols.push({ key: `q${here.fy}-${here.q}`, label: `Q${here.q} ${here.fyName}${qIdx.length < 3 ? ` (${qIdx.length} mo)` : ""}`, kind: "quarter", idx: qIdx });
      qIdx = [];
    }
    if (opts.annual && (!next || next.fy !== here.fy)) {
      cols.push({ key: `y${here.fy}`, label: `${here.fyName}${yIdx.length < 12 ? ` (${yIdx.length} mo)` : ""}`, kind: "year", idx: yIdx });
      yIdx = [];
    }
  });
  return cols;
}

/** Flows add up; opening balances take the first month; closing balances take the last. */
export function aggregate(values: number[], idx: number[], mode: "sum" | "first" | "last"): number {
  if (!idx.length) return 0;
  if (mode === "first") return values[idx[0]!]!;
  if (mode === "last") return values[idx[idx.length - 1]!]!;
  return Math.round(idx.reduce((s, i) => s + values[i]!, 0) * 100) / 100;
}
