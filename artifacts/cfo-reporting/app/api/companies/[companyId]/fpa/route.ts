import { NextRequest } from "next/server";
import { accountingRequest } from "@/lib/accounting/http";
import { fpaAction, getFpaView } from "@/lib/fpa/service";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;
export async function GET(request: NextRequest, context: { params: Promise<{ companyId: string }> }) {
  const y = Number(request.nextUrl.searchParams.get("year"));
  return accountingRequest(request, context.params, false, (tenant, companyId) => getFpaView(tenant, companyId, Number.isInteger(y) && y >= 2000 && y <= 2100 ? y : undefined));
}
// Create / refresh / save budget / save scenario / export / publish: OWNER or ADMIN only.
export async function POST(request: NextRequest, context: { params: Promise<{ companyId: string }> }) {
  return accountingRequest(request, context.params, true, fpaAction);
}
