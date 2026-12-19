import { NextRequest, NextResponse } from "next/server";
import { QBO_CALLBACK_PATH, QBO_STATE_COOKIE, getQboConfig } from "@/lib/qbo/config";
import { buildAuthorizationUrl, createOAuthState } from "@/lib/qbo/oauth";
import { clearOAuthStateCookie, redirectToDashboard } from "@/lib/qbo/http";
import { AccessError, requireCompany, requireConnectionManager, requireTenant } from "@/lib/tenant";
import { assertEncryptionConfigured } from "@/lib/qbo/encryption";
import { saveOAuthState } from "@/lib/qbo/state-store";

export const runtime = "nodejs";

// POST + same-origin check prevents another site from initiating an OAuth
// connection against the signed-in user's account.
export async function POST(request: NextRequest) {
  try {
    const tenant = await requireTenant();
    requireConnectionManager(tenant);
    const origin = request.headers.get("origin");
    const host = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ?? request.headers.get("host");
    if (!origin || new URL(origin).host !== host || request.headers.get("sec-fetch-site") === "cross-site") {
      return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
    }
    const contentType = request.headers.get("content-type")?.split(";")[0]?.trim();
    if (contentType !== "application/x-www-form-urlencoded" && contentType !== "multipart/form-data") {
      return NextResponse.json({ error: "Submit a company connection form." }, { status: 415 });
    }
    const form = await request.formData();
    const input = form.get("companyId");
    const companyId = typeof input === "string" && input ? input : null;
    if (input !== null && typeof input !== "string") return NextResponse.json({ error: "Invalid company." }, { status: 400 });
    if (companyId) await requireCompany(tenant, companyId);
    const config = getQboConfig();
    if (!config) return redirectToDashboard("error", "configuration");
    try { assertEncryptionConfigured(); } catch { return redirectToDashboard("error", "encryption"); }
    const state = createOAuthState();
    await saveOAuthState(tenant, state, companyId);
    const response = NextResponse.redirect(buildAuthorizationUrl(config, state), 303);
    response.cookies.set(QBO_STATE_COOKIE, state, {
      httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax",
      path: `${process.env.BASE_PATH && process.env.BASE_PATH !== "/" ? process.env.BASE_PATH : ""}${QBO_CALLBACK_PATH}`, maxAge: 600,
    });
    return response;
  } catch (error) {
    if (error instanceof AccessError) return NextResponse.json({ error: error.message }, { status: error.status });
    const response = redirectToDashboard("error", "authorization");
    clearOAuthStateCookie(response);
    return response;
  }
}