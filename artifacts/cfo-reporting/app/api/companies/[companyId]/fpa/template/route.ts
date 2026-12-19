import { NextRequest, NextResponse } from "next/server";
import { AccessError, requireTenant } from "@/lib/tenant";
import { AccountingError } from "@/lib/accounting/errors";
import { budgetTemplateFile } from "@/lib/fpa/service";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Any firm member may download the budget template for a plan.
export async function GET(request: NextRequest, context: { params: Promise<{ companyId: string }> }) {
  try {
    const tenant = await requireTenant(), { companyId } = await context.params;
    const year = Number(request.nextUrl.searchParams.get("year"));
    if (!Number.isInteger(year) || year < 2000 || year > 2100) return NextResponse.json({ error: "Choose a fiscal year." }, { status: 400 });
    const { buffer, filename } = await budgetTemplateFile(tenant, companyId, year);
    return new NextResponse(new Uint8Array(buffer), { headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof AccountingError || error instanceof AccessError) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: "The template could not be created." }, { status: 500 });
  }
}
