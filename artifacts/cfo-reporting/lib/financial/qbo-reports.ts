import "server-only";
import { qboApiBaseUrl } from "../qbo/config";
import { AccountingError } from "../accounting/errors";
import { decimal, units } from "./decimal";
import type { AccountingBasis, Category, Period, SourceReport } from "./types";

const record = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const categories = new Set(["Income", "COGS", "Expenses", "OtherIncome", "OtherExpenses"]);
const invalid = () => new AccountingError(502, "unsupported_financial_report", "QuickBooks returned an unsupported P&L report. The last saved actuals were preserved; no name-based matching was attempted.");
function money(value: unknown): string {
  if (value === "") return "0"; // Native QBO reports represent zero using blank cells.
  if (typeof value !== "string") throw invalid();
  try { return decimal(units(value)); } catch { throw invalid(); }
}
function cells(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value) || value.length !== 2 || !value.every(record)) throw invalid();
  return value;
}
// Account-only no-data reports may retain label-only section headings/totals.
// Reject actual account rows, IDs, monetary cells, and malformed nesting rather
// than letting the no-data flag conceal contradictory financial activity.
function validateEmptyRows(input: unknown) {
  let count = 0;
  const visit = (rows: unknown, depth = 0) => {
    if (rows === undefined) return;
    if (!Array.isArray(rows) || depth > 50) throw invalid();
    for (const row of rows) {
      if (!record(row) || ++count > 100_000 || row.type !== "Section" || typeof row.group !== "string") throw invalid();
      for (const label of [row.Header, row.Summary]) {
        if (label === undefined) continue;
        if (!record(label) || !Array.isArray(label.ColData) || label.ColData.length !== 1 ||
            !record(label.ColData[0]) || label.ColData[0].id != null || typeof label.ColData[0].value !== "string") throw invalid();
      }
      if (row.Rows !== undefined) {
        if (!record(row.Rows)) throw invalid();
        visit(row.Rows.Row, depth + 1);
      }
    }
  };
  visit(input);
}
export function contribution(category: Category, amount: string): bigint {
  return units(amount) * (category === "Income" || category === "OtherIncome" ? 1n : -1n);
}
export function parseProfitAndLoss(payload: unknown, period: Period, basis: AccountingBasis): SourceReport {
  if (!record(payload) || !record(payload.Header) || !record(payload.Columns) || !record(payload.Rows)) throw invalid();
  const header = payload.Header;
  if (header.ReportName !== "ProfitAndLoss" || header.ReportBasis !== basis || header.StartPeriod !== period.start ||
      header.EndPeriod !== period.end || header.SummarizeColumnsBy !== "Total" || typeof header.Currency !== "string" ||
      !/^[A-Z]{3}$/.test(header.Currency) || typeof header.Time !== "string" || !Number.isFinite(Date.parse(header.Time))) throw invalid();
  const columns = payload.Columns.Column;
  const noReportData = Array.isArray(header.Option) && header.Option.some(o => record(o) && o.Name === "NoReportData" && o.Value === "true");
  if (noReportData && Array.isArray(columns) && columns.length === 1 && record(columns[0]) && columns[0].ColType === "Account") {
    validateEmptyRows(payload.Rows.Row);
    return { period, basis, currency: header.Currency, generatedAt: header.Time, accounts: [], totals: {}, netIncome: null, noReportData };
  }
  if (!Array.isArray(columns) || columns.length !== 2 || !record(columns[0]) || !record(columns[1]) ||
      columns[0].ColType !== "Account" || columns[1].ColType !== "Money") throw invalid();
  const accounts = new Map<string, SourceReport["accounts"][number]>(), totals: Record<string, string> = {};
  let count = 0;
  const addAccount = (data: Record<string, unknown>[], category: Category | undefined, amount: string) => {
    const id = data[0]!.id, name = data[0]!.value;
    if (typeof id !== "string" || !id || id.length > 200 || typeof name !== "string" || !name) {
      throw new AccountingError(502, "account_ids_unavailable", "QuickBooks P&L account activity has no reliable account ID. Refresh stopped; no account-name workaround was used.");
    }
    if (!category || accounts.has(id)) throw invalid();
    accounts.set(id, { qboAccountId: id, name, category, amount });
  };
  const visit = (input: unknown, inherited?: Category, depth = 0): bigint => {
    if (input == null) return 0n;
    if (!Array.isArray(input) || depth > 50) throw invalid();
    let subtree = 0n;
    for (const raw of input) {
      if (!record(raw) || ++count > 100_000) throw invalid();
      const category = typeof raw.group === "string" && categories.has(raw.group) ? raw.group as Category : inherited;
      if (raw.type === "Data") {
        const data = cells(raw.ColData), amount = money(data[1]!.value);
        addAccount(data, category, amount);
        subtree += units(amount);
      } else if (raw.type === "Section") {
        const nested = record(raw.Rows) ? visit(raw.Rows.Row, category, depth + 1) : 0n;
        let direct = 0n;
        const heading = record(raw.Header) ? cells(raw.Header.ColData) : null;
        const summary = record(raw.Summary) ? money(cells(raw.Summary.ColData)[1]!.value) : null;
        if (heading?.[0]?.id != null) {
          // An account-parent Summary includes descendants. Subtract the
          // descendant totals to retain only the parent's own activity.
          if (summary === null) throw invalid();
          direct = units(summary) - nested;
          const explicit = money(heading[1]!.value);
          if (heading[1]!.value !== "" && units(explicit) !== direct) throw invalid();
          addAccount(heading, category, decimal(direct));
        } else if (heading && heading[1]!.value !== "" && money(heading[1]!.value) !== "0") {
          throw new AccountingError(502, "account_ids_unavailable", "QuickBooks P&L account activity has no reliable account ID. Refresh stopped; no account-name workaround was used.");
        }
        if (typeof raw.group === "string" && summary !== null) {
          if (totals[raw.group] !== undefined) throw invalid();
          totals[raw.group] = summary;
          if (categories.has(raw.group) && units(summary) !== nested + direct) throw invalid();
        }
        subtree += nested + direct;
      } else throw invalid();
    }
    return subtree;
  };
  visit(payload.Rows.Row);
  if (totals.NetIncome === undefined) {
    if (!noReportData || accounts.size) throw invalid();
  }
  if (noReportData && (Object.values(totals).some(t => units(t) !== 0n) || [...accounts.values()].some(a => units(a.amount) !== 0n))) throw invalid();
  return { period, basis, currency: header.Currency, generatedAt: header.Time, accounts: [...accounts.values()], totals, netIncome: totals.NetIncome ?? null, noReportData };
}

export async function qboFinancialReader(realmId: string, getToken: (rejected?: string) => Promise<string>) {
  let token = await getToken();
  return async (resource: "preferences" | "reports/ProfitAndLoss" | "reports/BalanceSheet" | "reports/CashFlow" | "reports/AgedReceivables" | "reports/AgedPayables" | "reports/BudgetVsActuals" | "reports/CustomerSales" | "reports/ItemSales" | "reports/VendorExpenses" | "reports/GeneralLedger", parameters: Record<string, string> = {}): Promise<unknown> => {
    const url = new URL(`/v3/company/${encodeURIComponent(realmId)}/${resource}`, qboApiBaseUrl());
    for (const [key, value] of Object.entries(parameters)) url.searchParams.set(key, value);
    url.searchParams.set("minorversion", "75");
    const request = async () => {
      try { return await fetch(url, { method: "GET", cache: "no-store", signal: AbortSignal.timeout(20_000), headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } }); }
      catch { throw new AccountingError(502, "financial_provider_unavailable", "QuickBooks financial reports could not be reached. The last saved actuals were preserved."); }
    };
    let response = await request();
    if (response.status === 401) { token = await getToken(token); response = await request(); }
    if (!response.ok) throw new AccountingError(response.status === 429 ? 429 : 502, "financial_provider_unavailable", "QuickBooks could not return financial reports. The last saved actuals were preserved. Retry later.");
    const body = await response.text();
    if (body.length > 10_000_000) throw invalid();
    try { return JSON.parse(body) as unknown; } catch { throw invalid(); }
  };
}
export function reportPreferences(payload: unknown): { basis: AccountingBasis; fiscalYearStartMonth: number } {
  const names = ["January","February","March","April","May","June","July","August","September","October","November","December"];
  if (!record(payload) || !record(payload.Preferences) || !record(payload.Preferences.ReportPrefs) || !record(payload.Preferences.AccountingInfoPrefs)) throw invalid();
  const basis = payload.Preferences.ReportPrefs.ReportBasis;
  const start = payload.Preferences.AccountingInfoPrefs.FirstMonthOfFiscalYear;
  if (basis !== "Cash" && basis !== "Accrual" || typeof start !== "string" || !names.includes(start)) throw invalid();
  return { basis: basis as AccountingBasis, fiscalYearStartMonth: names.indexOf(start) + 1 };
}