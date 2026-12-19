import { NextRequest } from "next/server";
import { accountingRequest } from "@/lib/accounting/http";
import { generatePack, getPackView } from "@/lib/report-packs/service";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;
export async function GET(request: NextRequest, context: { params: Promise<{ companyId: string }> }) {
  return accountingRequest(request, context.params, false, (tenant, companyId) => getPackView(tenant, companyId));
}
// OWNER/ADMIN only (enforced by accountingRequest + generatePack). Pulls live QBO reports and writes a new Google Sheet.
export async function POST(request: NextRequest, context: { params: Promise<{ companyId: string }> }) {
  return accountingRequest(request, context.params, true, generatePack);
}
