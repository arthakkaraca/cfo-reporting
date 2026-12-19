import { NextRequest } from "next/server";
import { accountingRequest } from "@/lib/accounting/http";
import { getChartData } from "@/lib/accounting/service";
import { reportTypes } from "@/lib/accounting/statement-types";
import { AccountingError } from "@/lib/accounting/errors";
export const runtime = "nodejs";
export async function GET(request: NextRequest, context: { params: Promise<{ companyId: string }> }) {
  return accountingRequest(request, context.params, false, (tenant, companyId) => {
    const reportType = request.nextUrl.searchParams.get("reportType") ?? "PROFIT_AND_LOSS";
    if (!reportTypes.some((type) => type === reportType)) throw new AccountingError(400, "invalid_statement_type", "Choose Profit & Loss or Balance Sheet.");
    return getChartData(tenant, companyId, reportType as typeof reportTypes[number], request.nextUrl.searchParams.get("includeActivity") === "1");
  });
}