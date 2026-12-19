import { notFound } from "next/navigation";
import FinancialStatements from "@/components/financial-statements";
import type { MonthlyView } from "@/lib/financial/monthly-types";
export const dynamic = "force-dynamic";

// Development-only synthetic sample. No server, database or provider imports.
// The component is rendered with example=true, which disables every fetch and POST.
const SAMPLE: MonthlyView = {
  company: { id: "sample", name: "Harbor & Pine Design Studio (sample)" },
  month: "2026-02", basis: "Accrual", type: "PROFIT_AND_LOSS",
  canRefresh: false, liveEnabled: false, connected: false,
  snapshot: { id: "00000000-0000-4000-8000-000000000003", capturedAt: "2026-03-04T15:12:00Z", currency: "USD",
    periodStart: "2026-02-01", periodEnd: "2026-02-28", sourceGeneratedAt: "2026-03-04T15:11:41Z", revision: 3 },
  lines: [
    { key: "a1", kind: "ACCOUNT", accountId: "41", name: "Design Services", section: "Income", amount: "84217.50", reportedAmount: null, calculatedAmount: null, mappingLine: "Revenue" },
    { key: "a2", kind: "ACCOUNT", accountId: "42", name: "Retainer Income", section: "Income", amount: "12600.00", reportedAmount: null, calculatedAmount: null, mappingLine: "Revenue" },
    { key: "a3", kind: "ACCOUNT", accountId: "51", name: "Contract Labor", section: "COGS", amount: "21384.12", reportedAmount: null, calculatedAmount: null, mappingLine: "Direct Costs" },
    { key: "a4", kind: "ACCOUNT", accountId: "61", name: "Payroll Expenses", section: "Expenses", amount: "38905.77", reportedAmount: null, calculatedAmount: null, mappingLine: "Personnel" },
    { key: "a5", kind: "ACCOUNT", accountId: "62", name: "Rent", section: "Expenses", amount: "6450.00", reportedAmount: null, calculatedAmount: null, mappingLine: "Occupancy" },
    { key: "a6", kind: "ACCOUNT", accountId: "63", name: "Software Subscriptions", section: "Expenses", amount: "1873.44", reportedAmount: null, calculatedAmount: null, mappingLine: null },
    { key: "c2", kind: "CONTROL", accountId: null, name: "Net Income", section: null, amount: null, reportedAmount: "28204.17", calculatedAmount: "28204.17", mappingLine: null },
  ],
  history: [
    { id: "00000000-0000-4000-8000-000000000003", capturedAt: "2026-03-04T15:12:00Z" },
    { id: "00000000-0000-4000-8000-000000000002", capturedAt: "2026-03-02T09:40:00Z" },
    { id: "00000000-0000-4000-8000-000000000001", capturedAt: "2026-03-01T08:05:00Z" },
  ],
  jobs: [{ id: "00000000-0000-4000-8000-0000000000aa", status: "FAILED", attempt: 2, errorCode: "RECONCILIATION_FAILED", availableAt: "2026-03-05T10:00:00Z", canRetry: false }],
};
const BALANCE_SHEET: MonthlyView = {
  ...SAMPLE, type: "BALANCE_SHEET", snapshot: { ...SAMPLE.snapshot!, periodStart: null },
  lines: [
    { key: "cash", kind: "ACCOUNT", accountId: "10", name: "Operating Bank", section: "Assets", amount: "150000", reportedAmount: "150000", calculatedAmount: null, mappingLine: "Cash and equivalents" },
    { key: "loan", kind: "ACCOUNT", accountId: "20", name: "Term Loan", section: "Liabilities", amount: "50000", reportedAmount: "50000", calculatedAmount: null, mappingLine: "Debt" },
    { key: "capital", kind: "ACCOUNT", accountId: "30", name: "Owner Capital", section: "Equity", amount: "71795.83", reportedAmount: "71795.83", calculatedAmount: null, mappingLine: "Contributed capital" },
    { key: "profit", kind: "SYSTEM", accountId: null, name: "Net Income", section: "Equity", amount: "28204.17", reportedAmount: "28204.17", calculatedAmount: null, mappingLine: null },
    { key: "assets-control", kind: "CONTROL", accountId: null, name: "Total Assets", section: null, amount: null, reportedAmount: "150000", calculatedAmount: "150000", mappingLine: null },
    { key: "le-control", kind: "CONTROL", accountId: null, name: "Total Liabilities and Equity", section: null, amount: null, reportedAmount: "150000", calculatedAmount: "150000", mappingLine: null },
  ],
};

export default async function FinancialStatementsExample({ searchParams }: {
  searchParams: Promise<{ type?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();
  const { type } = await searchParams;
  return <FinancialStatements initialView={type === "BALANCE_SHEET" ? BALANCE_SHEET : SAMPLE}
    example exampleViews={{ PROFIT_AND_LOSS: SAMPLE, BALANCE_SHEET }} />;
}
