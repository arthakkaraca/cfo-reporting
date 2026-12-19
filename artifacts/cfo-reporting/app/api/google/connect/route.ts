import { NextRequest, NextResponse } from "next/server";
import { AccessError, requireConnectionManager, requireTenant } from "@/lib/tenant";
import { createOAuthState } from "@/lib/qbo/oauth";
import { saveOAuthState } from "@/lib/qbo/state-store";
import { assertEncryptionConfigured } from "@/lib/qbo/encryption";
import { GOOGLE_CALLBACK_PATH, GOOGLE_STATE_COOKIE, getGoogleConfig, googleAuthorizationUrl } from "@/lib/report-packs/google";
import { basePath, redirectToReportPacks, sameOrigin } from "@/lib/report-packs/http";

export const runtime = "nodejs";

// POST + same-origin check: another site cannot start a Google connection for this firm.
export async function POST(request: NextRequest) {
  try {
    const tenant = await requireTenant();
    requireConnectionManager(tenant);
    if (!sameOrigin(request)) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
    const form = await request.formData();
    const returnTo = form.get("returnTo");
    if (!getGoogleConfig()) return redirectToReportPacks({ google: "error", reason: "configuration" }, typeof returnTo === "string" ? returnTo : null);
    try { assertEncryptionConfigured(); } catch { return redirectToReportPacks({ google: "error", reason: "encryption" }); }
    const state = createOAuthState();
    await saveOAuthState(tenant, state, null);
    const response = NextResponse.redirect(googleAuthorizationUrl(state), 303);
    const cookie = { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax" as const, path: `${basePath()}${GOOGLE_CALLBACK_PATH}`, maxAge: 600 };
    response.cookies.set(GOOGLE_STATE_COOKIE, state, cookie);
    response.cookies.set("google_oauth_return", typeof returnTo === "string" ? returnTo.slice(0, 200) : "", cookie);
    return response;
  } catch (error) {
    if (error instanceof AccessError) return NextResponse.json({ error: error.message }, { status: error.status });
    return redirectToReportPacks({ google: "error", reason: "authorization" });
  }
}
