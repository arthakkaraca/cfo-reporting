import "server-only";
import { QBO_SANDBOX_API_URL } from "../qbo/config";
import { AccountingError } from "./errors";

const invalid = () => new AccountingError(502, "invalid_source_data", "QuickBooks returned incomplete or invalid account data. Existing accounts were preserved.");
const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
function text(value: unknown, required = false): string | null {
  if (value == null && !required) return null;
  if (typeof value !== "string" || value.length > 2000 || (required && !value.trim())) throw invalid();
  return value;
}
function date(value: unknown) {
  if (value == null) return null;
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) throw invalid();
  return new Date(value);
}
// Expand lexical JSON decimals without Number conversion or rounding.
export function exactMoney(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== "string") throw invalid();
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(value);
  if (!match) throw invalid();
  const sign = match[1]!, whole = match[2]!, fraction = match[3] ?? "";
  const exponent = Number(match[4] ?? "0");
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 40) throw invalid();
  const digits = whole + fraction, point = whole.length + exponent;
  const expanded = point <= 0 ? "0." + "0".repeat(-point) + digits :
    point >= digits.length ? digits + "0".repeat(point - digits.length) : digits.slice(0, point) + "." + digits.slice(point);
  const [integerPart, fractionalPart = ""] = expanded.split(".");
  const integer = integerPart!.replace(/^0+(?=\d)/, ""), decimal = fractionalPart.replace(/0+$/, "");
  if (integer.length > 16 || decimal.length > 8) throw invalid();
  return sign + integer + (decimal ? "." + decimal : "");
}
type Reviver = (key: string, value: unknown, context: { source?: string }) => unknown;
const losslessParse = JSON.parse as unknown as (source: string, reviver: Reviver) => unknown;
export function parseAccountResponse(body: string) {
  try {
    return losslessParse(body, (key, value, context) =>
      (key === "CurrentBalance" || key === "CurrentBalanceWithSubAccounts") && typeof value === "number"
        ? context.source ?? (() => { throw invalid(); })() : value);
  } catch { throw invalid(); }
}
export function normalizeAccount(input: unknown) {
  if (!record(input) || typeof input.Active !== "boolean") throw invalid();
  const metadata = record(input.MetaData) ? input.MetaData : {};
  const currency = record(input.CurrencyRef) ? input.CurrencyRef : {};
  const parent = record(input.ParentRef) ? input.ParentRef : {};
  if (input.SubAccount != null && typeof input.SubAccount !== "boolean") throw invalid();
  return {
    qboAccountId: text(input.Id, true)!, name: text(input.Name, true)!,
    fullyQualifiedName: text(input.FullyQualifiedName), accountType: text(input.AccountType, true)!,
    accountSubType: text(input.AccountSubType), accountNumber: text(input.AcctNum),
    classification: text(input.Classification), currencyCode: text(currency.value), currencyName: text(currency.name),
    currentBalance: exactMoney(input.CurrentBalance), currentBalanceWithSubAccounts: exactMoney(input.CurrentBalanceWithSubAccounts),
    subAccount: input.SubAccount === true, parentQboAccountId: text(parent.value),
    active: input.Active, sourceCreatedAt: date(metadata.CreateTime), sourceUpdatedAt: date(metadata.LastUpdatedTime),
    sourceSyncToken: text(input.SyncToken),
  };
}
export type NormalizedAccount = ReturnType<typeof normalizeAccount>;
export const ACCOUNT_PAGE_SIZE = 1000;
export function validateAccountHierarchy(accounts: Iterable<Pick<NormalizedAccount, "qboAccountId" | "parentQboAccountId">>) {
  const parents = new Map([...accounts].map((a) => [a.qboAccountId, a.parentQboAccountId]));
  for (const id of parents.keys()) {
    const visited = new Set<string>();
    let ancestor: string | null | undefined = id;
    while (ancestor) {
      if (visited.has(ancestor)) throw invalid();
      visited.add(ancestor);
      ancestor = parents.get(ancestor);
    }
  }
}

export async function retrieveAllAccounts(realmId: string, getToken: (rejectedToken?: string) => Promise<string>, onRetrieved: (count: number) => void) {
  let token = await getToken(), start = 1;
  const all: NormalizedAccount[] = [], ids = new Set<string>();
  const deadline = Date.now() + 120_000;
  while (true) {
    if (Date.now() > deadline || all.length >= 100_000) throw new AccountingError(503, "sync_limit", "Account synchronization exceeded its safety limit. Existing accounts were preserved.");
    const url = new URL(`/v3/company/${encodeURIComponent(realmId)}/query`, QBO_SANDBOX_API_URL);
    url.searchParams.set("query", `SELECT * FROM Account WHERE Active IN (true, false) ORDERBY Id STARTPOSITION ${start} MAXRESULTS ${ACCOUNT_PAGE_SIZE}`);
    url.searchParams.set("minorversion", "75");
    const request = async () => {
      try {
        return await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(15_000), headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
      } catch { throw new AccountingError(502, "provider_unavailable", "QuickBooks could not be reached. Existing accounts were preserved."); }
    };
    let response = await request();
    if (response.status === 401) { token = await getToken(token); response = await request(); }
    if (!response.ok) throw new AccountingError(response.status === 429 ? 429 : 502, response.status === 429 ? "rate_limited" : "provider_unavailable",
      response.status === 429 ? "QuickBooks rate-limited this request. Wait and retry; existing accounts were preserved." : "QuickBooks could not return the account list. Existing accounts were preserved.");
    const payload = parseAccountResponse(await response.text());
    if (!record(payload) || !record(payload.QueryResponse)) throw invalid();
    const page = payload.QueryResponse.Account ?? [];
    if (!Array.isArray(page) || page.length > ACCOUNT_PAGE_SIZE) throw invalid();
    if (payload.QueryResponse.startPosition != null && payload.QueryResponse.startPosition !== start) throw invalid();
    onRetrieved(all.length + page.length);
    for (const item of page) {
      const account = normalizeAccount(item);
      if (ids.has(account.qboAccountId)) throw invalid();
      ids.add(account.qboAccountId);
      all.push(account);
    }
    if (page.length < ACCOUNT_PAGE_SIZE) break;
    start += page.length;
  }
  // Reject cyclic provider hierarchies before any local data changes.
  validateAccountHierarchy(all);
  return all;
}