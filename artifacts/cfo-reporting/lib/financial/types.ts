export const periodKeys = ["current", "priorMonth", "priorYear", "ytd"] as const;
export type PeriodKey = typeof periodKeys[number];
export type AccountingBasis = "Cash" | "Accrual";
export type Category = "Income" | "COGS" | "Expenses" | "OtherIncome" | "OtherExpenses";
export type Values = Record<PeriodKey, string>;
export type Period = { start: string; end: string };
export type SourceActual = { qboAccountId: string; name: string; category: Category; amount: string };
export type SourceReport = {
  period: Period; basis: AccountingBasis; currency: string; generatedAt: string;
  accounts: SourceActual[]; totals: Record<string, string>; netIncome: string | null; noReportData: boolean;
};
export type FinancialSnapshot = {
  version: 1; month: string; basis: AccountingBasis; fiscalYearStartMonth: number;
  reports: Record<PeriodKey, SourceReport>;
};
export type ActualRow = {
  qboAccountId: string; accountId: string | null; name: string; accountType: string;
  accountSubType: string | null; sourcePresent: boolean; active: boolean; values: Values;
  categories: Partial<Record<PeriodKey, Category>>; mapping: string | null; reportLineId: string | null;
  issue: string | null;
};
export type ManagementRow = {
  id: string; name: string; kind: "DETAIL" | "SUBTOTAL" | "CALCULATED";
  values: Record<PeriodKey, string | null>; percentage?: boolean;
};
export type FinancialView = {
  company: { id: string; name: string }; month: string; canRefresh: boolean; connected: boolean;
  snapshot: { id: string; fetchedAt: string; basis: AccountingBasis; currency: string; fiscalYearStartMonth: number } | null;
  periods: Record<PeriodKey, Period> | null; accounts: ActualRow[];
  sections: { id: string; name: string; rows: ManagementRow[] }[];
  unmapped: Record<PeriodKey, { count: number; netAmount: string; absoluteAmount: string }>;
  reconciliation: Record<PeriodKey, { qboNetIncome: string | null; sourceNetIncome: string; difference: string | null; reconciled: boolean; noReportData: boolean; mappedNetIncome: string; unmappedNetIncome: string; sourceTotals: Record<string, string> }> | null;
  templateName: string | null; limitations: string[];
};