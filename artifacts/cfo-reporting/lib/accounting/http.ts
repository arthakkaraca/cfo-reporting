import "server-only";
import { NextRequest, NextResponse } from "next/server";
import { AccessError, requireConnectionManager, requireTenant, type Tenant } from "../tenant";
import { AccountingError } from "./errors";

export async function accountingRequest(
  request: NextRequest, params: Promise<{ companyId: string }>, mutate: boolean,
  action: (tenant: Tenant, companyId: string, input: unknown) => Promise<unknown>,
) {
  try {
    const tenant = await requireTenant(), { companyId } = await params;
    let input: unknown;
    if (mutate) {
      requireConnectionManager(tenant);
      const origin = request.headers.get("origin");
      const host = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ?? request.headers.get("host");
      let sameOrigin = false;
      try { sameOrigin = !!origin && new URL(origin).host === host; } catch { /* fail closed */ }
      if (!sameOrigin || request.headers.get("sec-fetch-site") === "cross-site") return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
      if (request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json") return NextResponse.json({ error: "Send a JSON request." }, { status: 415 });
      const body = await request.text();
      if (body.length > 65536) return NextResponse.json({ error: "Request is too large." }, { status: 413 });
      try { input = JSON.parse(body); } catch { return NextResponse.json({ error: "Invalid JSON." }, { status: 400 }); }
    }
    return NextResponse.json(await action(tenant, companyId, input), { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof AccountingError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status, headers: { "Cache-Control": "private, no-store" } });
    if (error instanceof AccessError) return NextResponse.json({ error: error.message }, { status: error.status });
    // No upstream payload, SQL parameters, realm, tokens or stack traces.
    return NextResponse.json({ error: "This request could not be completed. Please try again." }, { status: 500 });
  }
}