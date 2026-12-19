import { NextResponse } from "next/server";
import { AccessError, requireTenant } from "@/lib/tenant";
import { listCompanies } from "@/lib/companies";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET() {
  try {
    const companies = await listCompanies(await requireTenant());
    return NextResponse.json({ companies }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof AccessError ? error.message : "Connection status unavailable." },
      { status: error instanceof AccessError ? error.status : 503, headers: { "Cache-Control": "no-store" } });
  }
}