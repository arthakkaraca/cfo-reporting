import { NextRequest } from "next/server";
import { accountingRequest } from "@/lib/accounting/http";
import { saveMappings } from "@/lib/accounting/reporting";
export const runtime = "nodejs";
export async function PATCH(request: NextRequest, context: { params: Promise<{ companyId: string }> }) {
  return accountingRequest(request, context.params, true, async (tenant, companyId, input) => {
    await saveMappings(tenant, companyId, input); return { ok: true };
  });
}