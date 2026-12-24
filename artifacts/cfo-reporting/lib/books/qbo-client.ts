import "server-only";
// QuickBooks read/write client for bookkeeping actions: queries, reads, creates, updates and deletes,
// with the company's rate limit, token refresh, retries on throttling, and idempotent writes (requestid).
import { AccountingError } from "../accounting/errors";
import type { Tenant } from "../access";
import { qboApiBaseUrl } from "../qbo/config";
import { getValidAccessToken } from "../qbo/token-store";
import { limited } from "../report-packs/service";

export type QboEntity = "purchase" | "deposit" | "payment" | "billpayment" | "account" | "transfer" | "journalentry";
type Obj = Record<string, unknown>;

export class QboWriteError extends AccountingError {
  constructor(message: string, readonly detail?: string) { super(502, "qbo_rejected", message); }
}

export function qboClient(tenant: Tenant, companyId: string, realmId: string) {
  let token: string | null = null;
  const base = (path: string) => new URL(`/v3/company/${encodeURIComponent(realmId)}/${path}`, qboApiBaseUrl());
  const call = limited(4, async (method: "GET" | "POST", path: string, params: Record<string, string>, body?: unknown): Promise<Obj> => {
    for (let attempt = 0; ; attempt++) {
      token ??= await getValidAccessToken(tenant, companyId);
      const url = base(path);
      for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
      url.searchParams.set("minorversion", "75");
      let res: Response;
      try {
        res = await fetch(url, { method, cache: "no-store", signal: AbortSignal.timeout(30_000),
          headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
          body: body ? JSON.stringify(body) : undefined });
      } catch {
        if (attempt < 2) { await sleep(1500 * (attempt + 1)); continue; }
        throw new AccountingError(502, "qbo_unreachable", "QuickBooks could not be reached. Nothing was changed by this step; try again.");
      }
      if (res.status === 401 && attempt === 0) { token = await getValidAccessToken(tenant, companyId, token); continue; }
      if ((res.status === 429 || res.status >= 500) && attempt < 3) { await sleep(2000 * (attempt + 1)); continue; }
      const text = await res.text();
      let json: Obj = {};
      try { json = text ? JSON.parse(text) as Obj : {}; } catch { /* not JSON */ }
      if (!res.ok || json.Fault) throw new QboWriteError(faultMessage(json) ?? `QuickBooks returned an error (${res.status}).`, text.slice(0, 2000));
      return json;
    }
  });
  async function query(sql: string, max = 5000): Promise<Obj[]> {
    const out: Obj[] = [];
    for (let start = 1; out.length < max; start += 1000) {
      const r = await call("GET", "query", { query: `${sql} startposition ${start} maxresults 1000` });
      const qr = (r.QueryResponse ?? {}) as Obj;
      const key = Object.keys(qr).find(k => Array.isArray(qr[k]));
      const rows = key ? qr[key] as Obj[] : [];
      out.push(...rows);
      if (rows.length < 1000) break;
    }
    return out;
  }
  const cap = (e: QboEntity) => ({ purchase: "Purchase", deposit: "Deposit", payment: "Payment", billpayment: "BillPayment", account: "Account", transfer: "Transfer", journalentry: "JournalEntry" })[e];
  return {
    query,
    async read(entity: QboEntity, id: string): Promise<Obj> { return (await call("GET", `${entity}/${encodeURIComponent(id)}`, {}))[cap(entity)] as Obj; },
    async create(entity: QboEntity, body: Obj, requestId: string): Promise<Obj> { return (await call("POST", entity, { requestid: requestId }, body))[cap(entity)] as Obj; },
    async update(entity: QboEntity, body: Obj, requestId: string): Promise<Obj> { return (await call("POST", entity, { operation: "update", requestid: requestId }, body))[cap(entity)] as Obj; },
    async remove(entity: QboEntity, ref: { Id: string; SyncToken: string }, requestId: string): Promise<void> { await call("POST", entity, { operation: "delete", requestid: requestId }, ref); },
    async bookCloseDate(): Promise<string | null> {
      const r = await call("GET", "preferences", {});
      const p = (r.Preferences ?? {}) as { AccountingInfoPrefs?: { BookCloseDate?: string } };
      return p.AccountingInfoPrefs?.BookCloseDate ?? null;
    },
  };
}
export type QboClient = ReturnType<typeof qboClient>;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
function faultMessage(json: Obj): string | null {
  const f = json.Fault as { Error?: { Message?: string; Detail?: string }[] } | undefined;
  const e = f?.Error?.[0];
  if (!e) return null;
  const msg = `${e.Message ?? "QuickBooks rejected the change"}${e.Detail ? `: ${e.Detail}` : ""}`;
  return msg.replace(/\s+/g, " ").slice(0, 400);
}
