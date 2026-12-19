import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  QBO_ACCOUNTING_SCOPE,
  QBO_AUTHORIZE_URL,
  QBO_SANDBOX_API_URL,
  QBO_TOKEN_URL,
  type QboConfig,
} from "./config";

export type QboProviderFailure = "token_exchange" | "company_lookup";

export class QboProviderError extends Error {
  constructor(readonly failure: QboProviderFailure) {
    super("QuickBooks Online request failed.");
    this.name = "QboProviderError";
  }
}

export interface QboTokenResponse {
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresAt: number;
  refreshTokenExpiresAt: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function createOAuthState(): string {
  return randomBytes(32).toString("base64url");
}

export function matchesOAuthState(
  expectedState: string | undefined,
  returnedState: string | null,
): boolean {
  if (!expectedState || !returnedState) return false;

  const expected = Buffer.from(expectedState, "utf8");
  const returned = Buffer.from(returnedState, "utf8");
  return (
    expected.length === returned.length &&
    timingSafeEqual(expected, returned)
  );
}

export function buildAuthorizationUrl(
  config: QboConfig,
  state: string,
): URL {
  const url = new URL(QBO_AUTHORIZE_URL);
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", QBO_ACCOUNTING_SCOPE);
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("state", state);
  return url;
}

export async function exchangeAuthorizationCode(
  config: QboConfig,
  code: string,
): Promise<QboTokenResponse> {
  return requestTokens(config, new URLSearchParams({
    grant_type: "authorization_code", code, redirect_uri: config.redirectUri,
  }));
}

export class QboRefreshRevokedError extends Error {
  constructor() { super("QuickBooks authorization expired. Reconnect the company."); }
}

export async function refreshTokens(config: QboConfig, refreshToken: string): Promise<QboTokenResponse> {
  return requestTokens(config, new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }));
}

async function requestTokens(config: QboConfig, body: URLSearchParams): Promise<QboTokenResponse> {
  let response: Response;
  try {
    response = await fetch(QBO_TOKEN_URL, {
      method: "POST",
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
      headers: {
        Authorization: `Basic ${Buffer.from(
          `${config.clientId}:${config.clientSecret}`,
          "utf8",
        ).toString("base64")}`,
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body,
    });
  } catch {
    throw new QboProviderError("token_exchange");
  }

  if (!response.ok) {
    if (body.get("grant_type") === "refresh_token" && response.status === 400) {
      const errorPayload: unknown = await response.json().catch(() => null);
      if (isRecord(errorPayload) && errorPayload.error === "invalid_grant") throw new QboRefreshRevokedError();
    }
    throw new QboProviderError("token_exchange");
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new QboProviderError("token_exchange");
  }

  if (!isRecord(payload)) {
    throw new QboProviderError("token_exchange");
  }

  const accessToken = payload.access_token;
  const refreshToken = payload.refresh_token;
  const accessExpiresIn = payload.expires_in;
  const refreshExpiresIn = payload.x_refresh_token_expires_in;

  if (
    typeof accessToken !== "string" ||
    !accessToken ||
    typeof refreshToken !== "string" ||
    !refreshToken ||
    typeof accessExpiresIn !== "number" ||
    !Number.isFinite(accessExpiresIn) ||
    accessExpiresIn <= 0 ||
    typeof refreshExpiresIn !== "number" ||
    !Number.isFinite(refreshExpiresIn) ||
    refreshExpiresIn <= 0
  ) {
    throw new QboProviderError("token_exchange");
  }

  const now = Date.now();
  return {
    accessToken,
    refreshToken,
    accessTokenExpiresAt: now + accessExpiresIn * 1000,
    refreshTokenExpiresAt: now + refreshExpiresIn * 1000,
  };
}

export async function getCompanyName(
  realmId: string,
  accessToken: string,
): Promise<string> {
  const encodedRealmId = encodeURIComponent(realmId);
  const url = new URL(
    `/v3/company/${encodedRealmId}/companyinfo/${encodedRealmId}`,
    QBO_SANDBOX_API_URL,
  );

  let response: Response;
  try {
    response = await fetch(url, {
      method: "GET",
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
      },
    });
  } catch {
    throw new QboProviderError("company_lookup");
  }

  if (!response.ok) {
    throw new QboProviderError("company_lookup");
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new QboProviderError("company_lookup");
  }

  if (!isRecord(payload) || !isRecord(payload.CompanyInfo)) {
    throw new QboProviderError("company_lookup");
  }

  const companyName =
    typeof payload.CompanyInfo.CompanyName === "string"
      ? payload.CompanyInfo.CompanyName.trim()
      : typeof payload.CompanyInfo.LegalName === "string"
        ? payload.CompanyInfo.LegalName.trim()
        : "";

  if (!companyName) {
    throw new QboProviderError("company_lookup");
  }

  return companyName.slice(0, 200);
}