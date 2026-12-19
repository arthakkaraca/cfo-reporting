export const QBO_AUTHORIZE_URL = "https://appcenter.intuit.com/connect/oauth2";
export const QBO_TOKEN_URL =
  "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer";
export const QBO_SANDBOX_API_URL =
  "https://sandbox-quickbooks.api.intuit.com";
export const QBO_PRODUCTION_API_URL = "https://quickbooks.api.intuit.com";

/**
 * QBO_ENVIRONMENT=production points every data call at real client books.
 * Anything else (including unset) keeps the sandbox. Production requires the
 * Intuit app's Production keys in QBO_CLIENT_ID / QBO_CLIENT_SECRET, and
 * companies connected against the sandbox must be reconnected.
 */
export function qboEnvironment(): "production" | "sandbox" {
  return process.env.QBO_ENVIRONMENT?.trim().toLowerCase() === "production" ? "production" : "sandbox";
}
export function qboApiBaseUrl(): string {
  return qboEnvironment() === "production" ? QBO_PRODUCTION_API_URL : QBO_SANDBOX_API_URL;
}
export const QBO_ACCOUNTING_SCOPE = "com.intuit.quickbooks.accounting";
export const QBO_CALLBACK_PATH = "/api/qbo/callback";
export const QBO_STATE_COOKIE = "qbo_oauth_state";
export const QBO_SESSION_COOKIE = "qbo_session";

export interface QboConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

/**
 * Read credentials only in server route handlers. The client secret is never
 * included in a response; the redirect URI must target this app's callback.
 */
export function getQboConfig(): QboConfig | null {
  const clientId = process.env.QBO_CLIENT_ID?.trim();
  const clientSecret = process.env.QBO_CLIENT_SECRET;
  const redirectUri = process.env.QBO_REDIRECT_URI?.trim();

  if (!clientId || !clientSecret?.trim() || !redirectUri) {
    return null;
  }

  try {
    const parsedRedirectUri = new URL(redirectUri);
    const isLocalDevelopment =
      process.env.NODE_ENV !== "production" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(
        parsedRedirectUri.hostname,
      );
    const isSecureProtocol = parsedRedirectUri.protocol === "https:";

    if (
      parsedRedirectUri.username ||
      parsedRedirectUri.password ||
      parsedRedirectUri.hash ||
      (!isSecureProtocol && !(isLocalDevelopment && parsedRedirectUri.protocol === "http:")) ||
      parsedRedirectUri.pathname.replace(/\/+$/, "") !== QBO_CALLBACK_PATH
    ) {
      return null;
    }
  } catch {
    return null;
  }

  return { clientId, clientSecret, redirectUri };
}