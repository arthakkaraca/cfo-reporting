import { NextRequest, NextResponse } from "next/server";
import { AccessError, requireConnectionManager, requireTenant } from "@/lib/tenant";
import { deleteGoogleConnection } from "@/lib/report-packs/store";
import { redirectToReportPacks, sameOrigin } from "@/lib/report-packs/http";

export const runtime = "nodejs";

// Removes the stored Google authorization. Spreadsheets already created stay in Drive.
export async function POST(request: NextRequest) {
  try {
    const tenant = await requireTenant();
    requireConnectionManager(tenant);
    if (!sameOrigin(request)) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
    const returnTo = (await request.formData()).get("returnTo");
    await deleteGoogleConnection(tenant.organizationId);
    return redirectToReportPacks({ google: "disconnected" }, typeof returnTo === "string" ? returnTo : null);
  } catch (error) {
    if (error instanceof AccessError) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: "Google could not be disconnected." }, { status: 500 });
  }
}
