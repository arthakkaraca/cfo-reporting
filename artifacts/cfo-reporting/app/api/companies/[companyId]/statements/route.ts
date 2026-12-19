import { NextRequest } from "next/server";
import { accountingRequest } from "@/lib/accounting/http";
import { getMonthlyView, refreshMonthlyStatements } from "@/lib/financial/monthly-server";
import { AccountingError } from "@/lib/accounting/errors";
import { WorkerError } from "@/lib/financial/worker/policy";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;
export async function GET(request: NextRequest, context: { params: Promise<{ companyId: string }> }) {
  const query = request.nextUrl.searchParams;
  return accountingRequest(request, context.params, false, (tenant, companyId) => getMonthlyView(tenant, companyId, {
    ...(query.has("month") ? { month: query.get("month") } : {}),
    ...(query.has("basis") ? { basis: query.get("basis") } : {}),
    ...(query.has("type") ? { type: query.get("type") } : {}),
    ...(query.has("snapshotId") ? { snapshotId: query.get("snapshotId") } : {}),
  }));
}
export async function POST(request: NextRequest, context: { params: Promise<{ companyId: string }> }) {
  return accountingRequest(request, context.params, true, async (tenant, companyId, input) => {
    try { return await refreshMonthlyStatements(tenant, companyId, input); }
    catch (error) {
      if (error instanceof WorkerError && error.code === "COMMIT_OUTCOME_UNKNOWN") {
        throw new AccountingError(503, error.code, "Commit outcome uncertain. Read saved job status before retrying.");
      }
      throw error;
    }
  });
}
