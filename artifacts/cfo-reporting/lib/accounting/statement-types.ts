import type { AccountView } from "./types";

export const reportTypes = ["PROFIT_AND_LOSS", "BALANCE_SHEET"] as const;
export type ReportType = typeof reportTypes[number];
export type AccountStatementType = ReportType | "UNKNOWN";
const normalize = (value: string) => value.toLowerCase().replace(/[^a-z]/g, "");
const profitAndLoss = new Set(["income", "costofgoodssold", "expense", "otherincome", "otherexpense"]);
const balanceSheet = new Set(["bank", "accountsreceivable", "accountspayable", "othercurrentasset", "othercurrentassets", "fixedasset", "fixedassets", "otherasset", "otherassets", "creditcard", "othercurrentliability", "othercurrentliabilities", "longtermliability", "longtermliabilities", "equity"]);

/** QBO's explicit AccountType wins over its broader Classification. Unknowns are never silently treated as P&L. */
export function accountStatementType(account: Pick<AccountView, "accountType" | "classification">): AccountStatementType {
  const type = normalize(account.accountType);
  if (profitAndLoss.has(type)) return "PROFIT_AND_LOSS";
  if (balanceSheet.has(type)) return "BALANCE_SHEET";
  const classification = normalize(account.classification ?? "");
  if (["revenue", "expense"].includes(classification)) return "PROFIT_AND_LOSS";
  if (["asset", "liability", "equity"].includes(classification)) return "BALANCE_SHEET";
  return "UNKNOWN";
}

export function isEligibleAccount(account: Pick<AccountView, "accountType" | "classification">, reportType: ReportType) {
  return accountStatementType(account) === reportType;
}

export function statementSummary(accounts: Pick<AccountView, "accountType" | "classification" | "reportLineId">[], reportType: ReportType) {
  const eligible = accounts.filter((account) => isEligibleAccount(account, reportType));
  return { eligibleAccounts: eligible.length, unmappedAccounts: eligible.filter((account) => !account.reportLineId).length };
}