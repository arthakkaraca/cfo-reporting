import "server-only";
import { accountMappingsTable, balanceSheetAccountMappingsTable, companyBalanceSheetTemplatesTable, companyReportTemplatesTable } from "@workspace/db";
import type { ReportType } from "./statement-types";

// P&L uses its original tables without any copy/backfill or key replacement.
export function statementStorage(reportType: ReportType) {
  return reportType === "BALANCE_SHEET"
    ? { assignments: companyBalanceSheetTemplatesTable, mappings: balanceSheetAccountMappingsTable }
    : { assignments: companyReportTemplatesTable, mappings: accountMappingsTable };
}