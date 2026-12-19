import { NextRequest, NextResponse } from "next/server";
import { AccessError, requireConnectionManager, requireTenant } from "@/lib/tenant";
import { matchesOAuthState } from "@/lib/qbo/oauth";
import { consumeOAuthState } from "@/lib/qbo/state-store";
import { encryptToken } from "@/lib/qbo/encryption";
import { GOOGLE_STATE_COOKIE, GoogleError, createFolder, exchangeGoogleCode } from "@/lib/report-packs/google";
import { saveGoogleConnection } from "@/lib/report-packs/store";
import { googleTokenScope } from "@/lib/report-packs/service";
import { basePath, redirectToReportPacks } from "@/lib/report-packs/http";
import { GOOGLE_CALLBACK_PATH } from "@/lib/report-packs/google";

export const runtime = "nodejs";

function done(params: Record<string, string>, returnTo: string | undefined) {
  const response = redirectToReportPacks(params, returnTo);
  const clear = { path: `${basePath()}${GOOGLE_CALLBACK_PATH}`, maxAge: 0 };
  response.cookies.set(GOOGLE_STATE_COOKIE, "", clear);
  response.cookies.set("google_oauth_return", "", clear);
  return response;
}

export async function GET(request: NextRequest) {
  const returnTo = request.cookies.get("google_oauth_return")?.value;
  try {
    const tenant = await requireTenant();
    requireConnectionManager(tenant);
    const state = request.nextUrl.searchParams.get("state");
    if (!matchesOAuthState(request.cookies.get(GOOGLE_STATE_COOKIE)?.value, state) || !state) return done({ google: "error", reason: "state" }, returnTo);
    if (!(await consumeOAuthState(tenant, state))) return done({ google: "error", reason: "state" }, returnTo);
    if (request.nextUrl.searchParams.get("error")) return done({ google: "error", reason: "denied" }, returnTo);
    const code = request.nextUrl.searchParams.get("code");
    if (!code || code.length > 2048) return done({ google: "error", reason: "callback" }, returnTo);
    const { refreshToken, accessToken, email } = await exchangeGoogleCode(code);
    const rootFolderId = await createFolder(accessToken, "CFO Reporting");
    await saveGoogleConnection(tenant.organizationId, tenant.userId, email, encryptToken(refreshToken, googleTokenScope(tenant.organizationId)), rootFolderId);
    return done({ google: "connected" }, returnTo);
  } catch (error) {
    if (error instanceof AccessError && error.status === 401) return NextResponse.json({ error: error.message }, { status: 401 });
    return done({ google: "error", reason: error instanceof GoogleError ? error.code : "authorization" }, returnTo);
  }
}
