import "server-only";
import type { CellFormat, RowStyle, SheetTab } from "./layout";

// Google OAuth + Drive + Sheets over plain HTTPS (no SDK).
// Scope drive.file: the app can only see and edit files and folders it created.
export const GOOGLE_SCOPES = "openid email https://www.googleapis.com/auth/drive.file";
export const GOOGLE_CALLBACK_PATH = "/api/google/callback";
export const GOOGLE_STATE_COOKIE = "google_oauth_state";

export class GoogleError extends Error {
  constructor(readonly code: "configuration" | "auth_revoked" | "not_found" | "provider", message: string) { super(message); this.name = "GoogleError"; }
}

export function getGoogleConfig() {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim(), clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  const redirectUri = process.env.GOOGLE_REDIRECT_URI?.trim();
  if (!clientId || !clientSecret || !redirectUri) return null;
  try { if (new URL(redirectUri).pathname.replace(/\/+$/, "") !== GOOGLE_CALLBACK_PATH) return null; } catch { return null; }
  return { clientId, clientSecret, redirectUri };
}

export function googleAuthorizationUrl(state: string) {
  const config = getGoogleConfig();
  if (!config) throw new GoogleError("configuration", "Google settings are incomplete.");
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: config.clientId, redirect_uri: config.redirectUri, response_type: "code", scope: GOOGLE_SCOPES,
    access_type: "offline", prompt: "consent", include_granted_scopes: "true", state,
  }).toString();
  return url.toString();
}

async function tokenRequest(body: Record<string, string>) {
  const config = getGoogleConfig();
  if (!config) throw new GoogleError("configuration", "Google settings are incomplete.");
  let response: Response;
  try {
    response = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST", cache: "no-store", signal: AbortSignal.timeout(15_000),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret, ...body }),
    });
  } catch { throw new GoogleError("provider", "Google could not be reached."); }
  const json = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) {
    if (json.error === "invalid_grant") throw new GoogleError("auth_revoked", "Google access was revoked or expired. Reconnect Google.");
    throw new GoogleError("provider", "Google rejected the sign-in request.");
  }
  return json;
}

export async function exchangeGoogleCode(code: string) {
  const config = getGoogleConfig();
  if (!config) throw new GoogleError("configuration", "Google settings are incomplete.");
  const json = await tokenRequest({ code, grant_type: "authorization_code", redirect_uri: config.redirectUri });
  if (typeof json.refresh_token !== "string" || typeof json.access_token !== "string") {
    throw new GoogleError("provider", "Google did not return offline access. Remove the app's access in your Google account and connect again.");
  }
  if (typeof json.scope === "string" && !json.scope.includes("drive.file")) throw new GoogleError("provider", "Google Drive access was not granted.");
  let email: string | null = null;
  if (typeof json.id_token === "string") {
    try { email = JSON.parse(Buffer.from(json.id_token.split(".")[1]!, "base64url").toString("utf8")).email ?? null; } catch { email = null; }
  }
  return { refreshToken: json.refresh_token, accessToken: json.access_token, email };
}

export async function googleAccessToken(refreshToken: string): Promise<string> {
  const json = await tokenRequest({ refresh_token: refreshToken, grant_type: "refresh_token" });
  if (typeof json.access_token !== "string") throw new GoogleError("provider", "Google did not return an access token.");
  return json.access_token;
}

async function api(token: string, method: string, url: string, body?: unknown): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetch(url, {
      method, cache: "no-store", signal: AbortSignal.timeout(60_000),
      headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch { throw new GoogleError("provider", "Google could not be reached."); }
  if (response.status === 401) throw new GoogleError("auth_revoked", "Google access was revoked. Reconnect Google.");
  if (response.status === 404) throw new GoogleError("not_found", "A Google Drive folder or file was not found.");
  if (!response.ok) throw new GoogleError("provider", `Google returned an error (${response.status}).`);
  return response.status === 204 ? {} : await response.json() as Record<string, unknown>;
}

export async function createFolder(token: string, name: string, parentId?: string | null): Promise<string> {
  const json = await api(token, "POST", "https://www.googleapis.com/drive/v3/files?fields=id&supportsAllDrives=true", {
    name, mimeType: "application/vnd.google-apps.folder", ...(parentId ? { parents: [parentId] } : {}),
  });
  return String(json.id);
}
/** True when the folder still exists and is not in the trash. */
export async function folderUsable(token: string, folderId: string): Promise<boolean> {
  try {
    const json = await api(token, "GET", `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(folderId)}?fields=id,trashed&supportsAllDrives=true`);
    return json.trashed !== true;
  } catch (e) { if (e instanceof GoogleError && e.code === "not_found") return false; throw e; }
}

// ---- Spreadsheet rendering ----
const COLORS = {
  forest: { red: 0.106, green: 0.302, blue: 0.243 },
  headerBg: { red: 0.906, green: 0.937, blue: 0.925 },
  sectionBg: { red: 0.965, green: 0.973, blue: 0.969 },
  grey: { red: 0.4, green: 0.4, blue: 0.4 },
};
const NUMBER_FORMATS: Record<Exclude<CellFormat, "text">, { type: string; pattern: string }> = {
  money: { type: "NUMBER", pattern: "#,##0.00;(#,##0.00);\"–\"" },
  percent: { type: "PERCENT", pattern: "0.0%" },
  days: { type: "NUMBER", pattern: "0.0\" days\"" },
  ratio: { type: "NUMBER", pattern: "0.00\"x\"" },
  months: { type: "NUMBER", pattern: "0.0\" months\"" },
};
function cellData(v: string | number | null, f: CellFormat | undefined, style: RowStyle) {
  const textFormat: Record<string, unknown> = { fontFamily: "Arial", fontSize: style === "title" ? 14 : 10 };
  if (style === "title" || style === "header" || style === "section" || style === "total") textFormat.bold = true;
  if (style === "title") textFormat.foregroundColor = COLORS.forest;
  if (style === "subtitle") textFormat.foregroundColor = COLORS.grey;
  const format: Record<string, unknown> = { textFormat, verticalAlignment: "MIDDLE" };
  if (style === "header") { format.backgroundColor = COLORS.headerBg; format.borders = { bottom: { style: "SOLID", color: COLORS.forest } }; }
  if (style === "section") format.backgroundColor = COLORS.sectionBg;
  if (style === "total") format.borders = { top: { style: "SOLID", color: COLORS.grey } };
  if (typeof v === "number" && f && f !== "text") { format.numberFormat = NUMBER_FORMATS[f]; format.horizontalAlignment = "RIGHT"; }
  if (style === "header" && typeof v === "string" && v) format.horizontalAlignment = "CENTER";
  const userEnteredValue = v === null || v === "" ? undefined : typeof v === "number" ? { numberValue: v } : { stringValue: v };
  return { ...(userEnteredValue ? { userEnteredValue } : {}), userEnteredFormat: format };
}

type SheetProps = { sheetId: number; title: string };
async function sheetList(token: string, spreadsheetId: string): Promise<SheetProps[]> {
  const json = await api(token, "GET", `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=sheets.properties(sheetId,title)`);
  return ((json.sheets ?? []) as { properties: SheetProps }[]).map(s => s.properties);
}

/**
 * Replaces every tab of `spreadsheetId` with `tabs` in one batchUpdate, which
 * Google applies all-or-nothing: if anything fails, the old contents stay.
 * Old tabs are renamed out of the way, the new ones added, then the old ones removed.
 */
async function writeTabs(token: string, spreadsheetId: string, tabs: SheetTab[]) {
  const existing = await sheetList(token, spreadsheetId);
  const base = Math.max(0, ...existing.map(s => s.sheetId)) + 1;
  const requests: unknown[] = [];
  existing.forEach((s, i) => requests.push({ updateSheetProperties: { properties: { sheetId: s.sheetId, title: `__old_${Date.now()}_${i}` }, fields: "title" } }));
  tabs.forEach((tab, index) => requests.push({ addSheet: { properties: {
    sheetId: base + index, title: tab.title, index,
    gridProperties: { rowCount: Math.max(tab.rows.length + 5, 20), columnCount: Math.max(...tab.rows.map(r => r.cells.length), tab.widths.length, 2), frozenRowCount: tab.freezeRows, hideGridlines: true },
  } } }));
  existing.forEach(s => requests.push({ deleteSheet: { sheetId: s.sheetId } }));
  tabs.forEach((tab, index) => {
    const sheetId = base + index;
    requests.push({ updateCells: {
      start: { sheetId, rowIndex: 0, columnIndex: 0 }, fields: "userEnteredValue,userEnteredFormat",
      rows: tab.rows.map(row => ({ values: row.cells.map(c => cellData(c.v, c.f, row.style)) })),
    } });
    tab.widths.forEach((pixelSize, i) => requests.push({ updateDimensionProperties: {
      range: { sheetId, dimension: "COLUMNS", startIndex: i, endIndex: i + 1 }, properties: { pixelSize }, fields: "pixelSize",
    } }));
  });
  await api(token, "POST", `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`, { requests });
  return { spreadsheetId, url: `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit` };
}

/** Creates a spreadsheet in `folderId` with one tab per SheetTab; returns its id and URL. */
export async function createSpreadsheet(token: string, folderId: string, name: string, tabs: SheetTab[]) {
  const file = await api(token, "POST", "https://www.googleapis.com/drive/v3/files?fields=id&supportsAllDrives=true", {
    name, mimeType: "application/vnd.google-apps.spreadsheet", parents: [folderId],
  });
  return writeTabs(token, String(file.id), tabs);
}

/** Rewrites an existing spreadsheet in place (same file, same link). Null if it no longer exists or is in the trash. */
export async function replaceSpreadsheet(token: string, spreadsheetId: string, tabs: SheetTab[]) {
  if (!(await folderUsable(token, spreadsheetId))) return null;
  try { return await writeTabs(token, spreadsheetId, tabs); }
  catch (e) { if (e instanceof GoogleError && e.code === "not_found") return null; throw e; }
}

/** Gives `email` view-only access to a file the app created, with Google's usual notification email. */
export async function shareFile(token: string, fileId: string, email: string, message?: string) {
  const q = new URLSearchParams({ sendNotificationEmail: "true", supportsAllDrives: "true", fields: "id" });
  if (message) q.set("emailMessage", message.slice(0, 500));
  await api(token, "POST", `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions?${q}`, { type: "user", role: "reader", emailAddress: email });
}
