import { AccountingError } from "../accounting/errors";
import { decimal, units } from "./decimal";
import { parseProfitAndLoss } from "./qbo-reports";
import { expectedPeriods, type Line, type Statement } from "./worker/bundle";
import { validateBundle } from "./worker/bundle";
import type { Basis, StatementType } from "./worker/policy";

export type NativeReader = (resource: "preferences" | "reports/ProfitAndLoss" | "reports/BalanceSheet",
  parameters?: Record<string, string>) => Promise<unknown>;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const unsupported = (message = "QuickBooks returned an unsupported financial statement.") =>
  new AccountingError(422, "unsupported_statement", `${message} No new usable snapshot was published; previous statements remain intact.`);
function money(v: unknown) {
  if (typeof v !== "string") throw unsupported();
  try { return decimal(units(v === "" ? "0" : v)); } catch { throw unsupported("QuickBooks returned an invalid exact-decimal amount."); }
}
function control(key: string, reported: string, calculated: string, path: string): Line {
  if (units(reported) !== units(calculated)) throw new AccountingError(422, "reconciliation_failed", "Native QuickBooks totals did not reconcile. Previous snapshots were preserved.");
  return { lineKey: `control:${key}`, sourcePath: path, rowKind: "CONTROL", qboAccountId: null,
    sourceName: key === "PL_NET_INCOME" ? "Net income" : key === "BS_TOTAL_ASSETS" ? "Total assets" : "Total liabilities and equity",
    sectionCode: null, controlKey: key, reportedAmount: reported, calculatedAmount: calculated };
}
function cols(value: unknown): Record<string, unknown>[] {
  if (!object(value) || !Array.isArray(value.ColData) || value.ColData.length !== 2 || !value.ColData.every(object)) throw unsupported();
  return value.ColData;
}
export function normalizeBalanceSheet(payload: unknown, end: string, basis: Basis): Line[] {
  if (!object(payload) || !object(payload.Header) || !object(payload.Columns) || !object(payload.Rows)) throw unsupported();
  const h = payload.Header, columns = payload.Columns.Column;
  if (h.ReportName !== "BalanceSheet" || h.ReportBasis !== basis || h.EndPeriod !== end ||
      h.SummarizeColumnsBy !== "Total" || !Array.isArray(columns) || columns.length !== 2 ||
      !object(columns[0]) || !object(columns[1]) || columns[0].ColType !== "Account" || columns[1].ColType !== "Money") throw unsupported();
  if (Array.isArray(h.Option) && h.Option.some(o => object(o) && o.Name === "NoReportData" && o.Value === "true")) {
    throw unsupported("QuickBooks supplied no native monetary controls for this period.");
  }
  const lines: Line[] = [], ids = new Set<string>(), systemKeys = new Set<string>(), totals = new Map<string, string>();
  let count = 0;
  const add = (data: Record<string, unknown>[], section: string | undefined, amount: string, path: string, group: unknown) => {
    if (!section || typeof data[0]!.value !== "string" || !data[0]!.value || data[0]!.value.length > 1000) throw unsupported();
    const id = data[0]!.id;
    const system = id == null && section === "Equity" && (group === "NetIncome" || group === "RetainedEarnings");
    if (!system && (typeof id !== "string" || !id || id.length > 200 || ids.has(id))) throw unsupported("A native account ID is missing or duplicated.");
    if (system && systemKeys.has(group as string)) throw unsupported();
    if (system) systemKeys.add(group as string); else ids.add(id as string);
    lines.push({ lineKey: system ? `system:${group}` : `account:${id}`, sourcePath: path,
      rowKind: system ? "SYSTEM" : "ACCOUNT", qboAccountId: system ? null : id as string,
      sourceName: data[0]!.value, sectionCode: section, controlKey: null, reportedAmount: amount, calculatedAmount: null });
  };
  const visit = (input: unknown, inherited?: string, path = "Rows.Row", depth = 0): bigint => {
    if (input === undefined) return 0n;
    if (!Array.isArray(input) || depth > 40) throw unsupported();
    let sum = 0n;
    for (const [index, raw] of input.entries()) {
      if (!object(raw) || ++count > 100_000) throw unsupported();
      const p = `${path}[${index}]`, group = raw.group;
      const section = ["Assets", "Liabilities", "Equity"].includes(String(group)) ? String(group) : inherited;
      if (raw.type === "Data") {
        const data = cols(raw), amount = money(data[1]!.value);
        add(data, section, amount, `${p}.ColData`, group); sum += units(amount);
      } else if (raw.type === "Section") {
        if (raw.Rows !== undefined && !object(raw.Rows)) throw unsupported();
        const nested = visit(object(raw.Rows) ? raw.Rows.Row : undefined, section, `${p}.Rows.Row`, depth + 1);
        const header = raw.Header === undefined ? null : cols(raw.Header);
        const summary = raw.Summary === undefined ? null : cols(raw.Summary);
        const total = summary ? money(summary[1]!.value) : null;
        let direct = 0n;
        if (header?.[0]!.id != null) {
          if (total === null) throw unsupported();
          direct = units(total) - nested;
          if (header[1]!.value !== "" && units(money(header[1]!.value)) !== direct) throw unsupported();
          add(header, section, decimal(direct), `${p}.Header`, group);
        } else if (section === "Equity" && (group === "NetIncome" || group === "RetainedEarnings") && total !== null) {
          if (nested !== 0n || !summary) throw unsupported();
          direct = units(total); add(summary, section, total, `${p}.Summary`, group);
        } else {
          if (header && header[1]!.value !== "" && units(money(header[1]!.value)) !== 0n) throw unsupported();
          if (total !== null && units(total) !== nested) throw unsupported("A native Balance Sheet subtotal did not reconcile.");
        }
        if (typeof group === "string" && total !== null) {
          if (totals.has(group)) throw unsupported();
          totals.set(group, total);
        }
        sum += nested + direct;
      } else throw unsupported();
    }
    return sum;
  };
  visit(payload.Rows.Row);
  let assets = 0n, liabilities = 0n, equity = 0n;
  for (const l of lines) {
    const n = units(l.reportedAmount!);
    if (l.sectionCode === "Assets") assets += n;
    if (l.sectionCode === "Liabilities") liabilities += n;
    if (l.sectionCode === "Equity") equity += n;
  }
  const totalAssets = totals.get("Assets"), totalLE = totals.get("LiabilitiesAndEquity");
  if (totalAssets === undefined || totalLE === undefined || assets !== liabilities + equity) throw unsupported("Balance Sheet equation or native totals are missing or inconsistent.");
  lines.push(control("BS_TOTAL_ASSETS", totalAssets, decimal(assets), "Rows.Assets.Summary"),
    control("BS_LIABILITIES_EQUITY", totalLE, decimal(liabilities + equity), "Rows.LiabilitiesAndEquity.Summary"));
  return lines;
}

// QBO I/O and decimal normalization happen before the bounded publication tx.
// The installed contract intentionally requires 3 monthly P&Ls plus fiscal YTD.
export async function retrieveMonthlyBundle(reader: NativeReader, type: StatementType, month: string,
  basis: Basis, fiscalYearStartMonth: number): Promise<Statement[]> {
  const scope = { statementType: type, reportingMonth: `${month}-01`, accountingBasis: basis };
  const bundle: Statement[] = [];
  const deadline = Date.now() + 95_000; // reserve time inside the 120-second lease
  for (const period of expectedPeriods(scope, fiscalYearStartMonth)) {
    if (Date.now() >= deadline) throw new AccountingError(503, "financial_fetch_timeout", "Financial retrieval exceeded its lease budget.");
    const parameters: Record<string, string> = { end_date: period.end, accounting_method: basis, summarize_column_by: "Total" };
    if (period.start) parameters.start_date = period.start;
    const payload = await reader(type === "PROFIT_AND_LOSS" ? "reports/ProfitAndLoss" : "reports/BalanceSheet", parameters);
    if (!object(payload) || !object(payload.Header)) throw unsupported();
    let lines: Line[];
    if (type === "PROFIT_AND_LOSS") {
      const report = parseProfitAndLoss(payload, { start: period.start!, end: period.end }, basis);
      if (report.noReportData || report.netIncome === null) throw unsupported("QuickBooks supplied no reconcilable native P&L total.");
      lines = report.accounts.map(a => ({ lineKey: `account:${a.qboAccountId}`, sourcePath: `Accounts/${a.qboAccountId}`,
        rowKind: "ACCOUNT", qboAccountId: a.qboAccountId, sourceName: a.name, sectionCode: a.category,
        controlKey: null, reportedAmount: a.amount, calculatedAmount: null }));
      let net = 0n;
      for (const a of report.accounts) net += units(a.amount) * (a.category === "Income" || a.category === "OtherIncome" ? 1n : -1n);
      lines.push(control("PL_NET_INCOME", report.netIncome, decimal(net), "Rows.NetIncome.Summary"));
    } else lines = normalizeBalanceSheet(payload, period.end, basis);
    bundle.push({ periodKind: period.kind as Statement["periodKind"], periodMonth: period.month, periodStart: period.start,
      periodEnd: period.end, currency: String(payload.Header.Currency), fiscalYearStartMonth,
      sourceGeneratedAt: String(payload.Header.Time), capturedAt: new Date().toISOString(),
      parserVersion: "monthly-native-v1", qualityStatus: "RECONCILED", noReportData: false, accountingBasis: basis,
      sourceReport: payload, lines });
  }
  validateBundle(scope, bundle);
  return bundle;
}
