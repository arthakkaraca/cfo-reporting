import { NextRequest } from "next/server";
import { accountingRequest } from "@/lib/accounting/http";
import { getFinancialView, refreshFinancials } from "@/lib/financial/service";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: NextRequest, context: { params: Promise<{ companyId: string }> }) {
  return accountingRequest(request, context.params, false, (tenant, companyId) => getFinancialView(tenant, companyId, request.nextUrl.searchParams.get("month") ?? undefined));
}
export async function POST(request: NextRequest, context: { params: Promise<{ companyId: string }> }) {
  return accountingRequest(request, context.params, true, refreshFinancials);
}