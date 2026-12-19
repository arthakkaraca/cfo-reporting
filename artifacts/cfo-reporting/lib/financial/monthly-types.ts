export type MonthlyBasis = "Cash" | "Accrual";
export type MonthlyStatementType = "PROFIT_AND_LOSS" | "BALANCE_SHEET";
export type MonthlyLine = {
  key: string; kind: "ACCOUNT" | "SYSTEM" | "CONTROL"; accountId: string | null;
  name: string; section: string | null; amount: string | null;
  reportedAmount: string | null; calculatedAmount: string | null; mappingLine: string | null;
};
export type MonthlyView = {
  company: { id: string; name: string }; month: string; basis: MonthlyBasis;
  type: MonthlyStatementType; canRefresh: boolean; liveEnabled: boolean; connected: boolean;
  snapshot: null | { id: string; capturedAt: string; currency: string; periodStart: string | null;
    periodEnd: string; sourceGeneratedAt: string; revision: number };
  lines: MonthlyLine[];
  history: { id: string; capturedAt: string }[];
  jobs: { id: string; status: string; attempt: number; errorCode: string | null;
    availableAt: string; canRetry: boolean }[];
};
