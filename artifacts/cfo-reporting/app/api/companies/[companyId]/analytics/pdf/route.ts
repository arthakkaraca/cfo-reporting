import { NextRequest, NextResponse } from "next/server";
import { AccessError, requireTenant } from "@/lib/tenant";
import { AccountingError } from "@/lib/accounting/errors";
import { analyticsPdf } from "@/lib/analytics/service";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Any firm member may create the branded analytics PDF (read-only; uses the saved analytics, no QuickBooks call).
export async function POST(request: NextRequest, context: { params: Promise<{ companyId: string }> }) {
  try {
    const tenant = await requireTenant(), { companyId } = await context.params;
    const origin = request.headers.get("origin");
    const host = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ?? request.headers.get("host");
    let sameOrigin = false;
    try { sameOrigin = !!origin && new URL(origin).host === host; } catch { /* fail closed */ }
    if (!sameOrigin || request.headers.get("sec-fetch-site") === "cross-site") return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
    if (request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json") return NextResponse.json({ error: "Send a JSON request." }, { status: 415 });
    const body = await request.text();
    if (body.length > 32768) return NextResponse.json({ error: "Request is too large." }, { status: 413 });
    let input: unknown;
    try { input = JSON.parse(body); } catch { return NextResponse.json({ error: "Invalid JSON." }, { status: 400 }); }
    const { bytes, filename } = await analyticsPdf(tenant, companyId, input);
    return new NextResponse(new Uint8Array(bytes), { headers: { "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${filename.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "")}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof AccountingError || error instanceof AccessError) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: "The PDF could not be created. Please try again." }, { status: 500 });
  }
}
