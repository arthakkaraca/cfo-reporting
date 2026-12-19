import { NextRequest } from "next/server";
import { accountingRequest } from "@/lib/accounting/http";
import { syncChartOfAccounts } from "@/lib/accounting/sync";
export const runtime = "nodejs";
export async function POST(request: NextRequest, context: { params: Promise<{ companyId: string }> }) {
  return accountingRequest(request, context.params, true, async (tenant, companyId) => ({ run: await syncChartOfAccounts(tenant, companyId) }));
}