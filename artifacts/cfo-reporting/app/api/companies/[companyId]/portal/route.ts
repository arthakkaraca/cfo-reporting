import { NextRequest } from "next/server";
import { accountingRequest } from "@/lib/accounting/http";
import { listClients, portalAction } from "@/lib/portal/service";
import { requireCompany } from "@/lib/access";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const publicOrigin = (request: NextRequest) => {
  const host = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ?? request.headers.get("host") ?? "";
  const proto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ?? "https";
  const base = process.env.BASE_PATH && process.env.BASE_PATH !== "/" ? process.env.BASE_PATH.replace(/\/$/, "") : "";
  return `${proto}://${host}${base}`;
};
// Any firm member can see who has dashboard access.
export async function GET(request: NextRequest, context: { params: Promise<{ companyId: string }> }) {
  return accountingRequest(request, context.params, false, async (tenant, companyId) => {
    await requireCompany(tenant, companyId);
    return { clients: await listClients(tenant, companyId) };
  });
}
// Publish / unpublish a month, invite / revoke a client: OWNER or ADMIN, same-origin JSON only.
export async function POST(request: NextRequest, context: { params: Promise<{ companyId: string }> }) {
  return accountingRequest(request, context.params, true, (tenant, companyId, input) => portalAction(tenant, companyId, input, publicOrigin(request)));
}
