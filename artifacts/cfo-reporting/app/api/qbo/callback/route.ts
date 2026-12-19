import { NextRequest, NextResponse } from "next/server";
import { QBO_STATE_COOKIE, getQboConfig } from "@/lib/qbo/config";
import { exchangeAuthorizationCode, getCompanyName, matchesOAuthState, QboProviderError } from "@/lib/qbo/oauth";
import { saveConnection } from "@/lib/qbo/token-store";
import { clearOAuthStateCookie, redirectToDashboard } from "@/lib/qbo/http";
import { AccessError, requireConnectionManager, requireTenant } from "@/lib/tenant";
import { consumeOAuthState } from "@/lib/qbo/state-store";
import { assertEncryptionConfigured } from "@/lib/qbo/encryption";

export const runtime = "nodejs";

function errorRedirect(reason: string): NextResponse {
  const response = redirectToDashboard("error", reason);
  clearOAuthStateCookie(response);
  return response;
}

export async function GET(request: NextRequest) {
  try {
    const tenant = await requireTenant();
    requireConnectionManager(tenant);
    const returnedState = request.nextUrl.searchParams.get("state");
    const expectedState = request.cookies.get(QBO_STATE_COOKIE)?.value;
    if (!matchesOAuthState(expectedState, returnedState) || !returnedState || returnedState.length !== 43) return errorRedirect("state");
    // One-use state is bound to the verified user AND their firm in PostgreSQL.
    const intent = await consumeOAuthState(tenant, returnedState);
    if (!intent) return errorRedirect("state");
    const providerError = request.nextUrl.searchParams.get("error");
    if (providerError) return errorRedirect(providerError === "access_denied" ? "denied" : "authorization");
    const code = request.nextUrl.searchParams.get("code");
    const realmId = request.nextUrl.searchParams.get("realmId");
    if (!code || code.length > 512 || !realmId || !/^\d{1,32}$/.test(realmId)) return errorRedirect("callback");
    const config = getQboConfig();
    if (!config) return errorRedirect("configuration");
    try { assertEncryptionConfigured(); } catch { return errorRedirect("encryption"); }
    await saveConnection(tenant, intent.companyId, realmId, async () => {
      const tokens = await exchangeAuthorizationCode(config, code);
      const companyName = await getCompanyName(realmId, tokens.accessToken);
      return { tokens, companyName };
    });
    const response = redirectToDashboard("connected");
    clearOAuthStateCookie(response);
    return response;
  } catch (error) {
    if (error instanceof AccessError && error.status === 401) {
      const response = NextResponse.json({ error: error.message }, { status: 401 });
      clearOAuthStateCookie(response);
      return response;
    }
    return errorRedirect(error instanceof QboProviderError ? error.failure : error instanceof AccessError ? "company_conflict" : "authorization");
  }
}