import { NextRequest, NextResponse } from "next/server";
import { AccessError, requireConnectionManager, requireTenant } from "@/lib/tenant";
import { AccountingError } from "@/lib/accounting/errors";
import { importBudgetFile } from "@/lib/fpa/service";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const MAX_BYTES = 5 * 1024 * 1024;
// OWNER/ADMIN, same-origin multipart upload of a filled-in budget template (.xlsx, up to 5 MB).
export async function POST(request: NextRequest, context: { params: Promise<{ companyId: string }> }) {
  try {
    const tenant = await requireTenant(), { companyId } = await context.params;
    requireConnectionManager(tenant);
    const origin = request.headers.get("origin");
    const host = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ?? request.headers.get("host");
    let same = false; try { same = !!origin && new URL(origin).host === host; } catch { /* fail closed */ }
    if (!same || request.headers.get("sec-fetch-site") === "cross-site") return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
    if (Number(request.headers.get("content-length") ?? 0) > MAX_BYTES + 100_000) return NextResponse.json({ error: "The file is larger than 5 MB." }, { status: 413 });
    const form = await request.formData();
    const file = form.get("file"), year = Number(form.get("fiscalYear"));
    if (!(file instanceof File) || !Number.isInteger(year)) return NextResponse.json({ error: "Choose the filled-in template (.xlsx)." }, { status: 400 });
    if (file.size > MAX_BYTES) return NextResponse.json({ error: "The file is larger than 5 MB." }, { status: 413 });
    if (!/\.xlsx$/i.test(file.name)) return NextResponse.json({ error: "Save the template as an Excel workbook (.xlsx) and try again." }, { status: 415 });
    return NextResponse.json(await importBudgetFile(tenant, companyId, year, await file.arrayBuffer()), { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof AccountingError || error instanceof AccessError) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: "The budget could not be imported. Please try again." }, { status: 500 });
  }
}
