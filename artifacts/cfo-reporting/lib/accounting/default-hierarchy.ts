import type { ReportType } from "./statement-types";

export type DefaultSection = { name: string; detail?: string[]; calculated?: string[]; total?: string };
export const defaultHierarchies: Record<ReportType, DefaultSection[]> = {
  PROFIT_AND_LOSS: [
    { name: "Revenue", detail: ["Product Revenue", "Service Revenue", "Shipping / Other Operating Revenue", "Discounts & Returns"], total: "Total Revenue" },
    { name: "Cost of Goods Sold", detail: ["Product / Material Costs", "Direct Labor", "Freight / Shipping", "Merchant / Transaction Costs", "Other Direct Costs"], total: "Total Cost of Goods Sold" },
    { name: "Gross Profit", calculated: ["Gross Profit"] },
    { name: "Operating Expenses", detail: ["Payroll & Benefits", "Sales & Marketing", "Occupancy", "Technology & Software", "Professional Fees", "Insurance", "Travel & Entertainment", "Vehicle / Auto", "Office & Administrative", "Depreciation & Amortization", "Other Operating Expenses"], total: "Total Operating Expenses" },
    { name: "Operating Income / EBITDA", calculated: ["Operating Income", "EBITDA"] },
    { name: "Other Income / Expense", detail: ["Interest Income", "Interest Expense", "Other Income", "Other Expense"], total: "Total Other Income / Expense" },
    { name: "Net Income", calculated: ["Net Income"] },
  ],
  BALANCE_SHEET: [
    { name: "Assets", detail: ["Cash & Bank", "Accounts Receivable", "Other Current Assets", "Fixed Assets", "Other Assets"], total: "Total Assets" },
    { name: "Liabilities", detail: ["Accounts Payable", "Credit Cards", "Other Current Liabilities", "Long-Term Liabilities"], total: "Total Liabilities" },
    { name: "Equity", detail: ["Equity"], total: "Total Equity" },
  ],
};

// One-to-one upgrades retain line IDs and every existing mapping. Custom names are never renamed.
export const legacyDetailNames: Record<string, string> = {
  "Product Revenue": "Product Sales",
  "Service Revenue": "Services",
  "Shipping / Other Operating Revenue": "Other Revenue",
  "Product / Material Costs": "Product Costs",
  "Freight / Shipping": "Freight and Fulfillment",
  "Payroll & Benefits": "Payroll",
  "Sales & Marketing": "Sales and Marketing",
  "Technology & Software": "Software and Subscriptions",
  "Depreciation & Amortization": "Depreciation and Amortization",
};
export const legacyPositions: Record<string, number> = {
  "Depreciation and Amortization": 500,
  "Other Operating Expenses": 600,
  "Other Income": 0,
  "Interest Expense": 100,
  "Other Expense": 200,
};