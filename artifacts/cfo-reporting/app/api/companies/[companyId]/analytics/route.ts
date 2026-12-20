import { NextRequest } from "next/server";
import { accountingRequest } from "@/lib/accounting/http";
import { analyticsAction, getAnalyticsView } from "@/lib/analytics/service";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;
export async function GET(request: NextRequest, context: { params: Promise<{ companyId: string }> }) {
  return accountingRequest(request, context.params, false, (tenant, companyId) => getAnalyticsView(tenant, companyId));
}
// Refresh from QuickBooks, manage benchmark sets: OWNER or ADMIN only.
export async function POST(request: NextRequest, context: { params: Promise<{ companyId: string }> }) {
  return accountingRequest(request, context.params, true, analyticsAction);
}
