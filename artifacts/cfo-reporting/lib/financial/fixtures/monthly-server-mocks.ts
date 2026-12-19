// Only substituted by scripts/test-monthly-financials.cjs. Never a runtime import.
export const COMPANY = "10000000-0000-4000-8000-000000000001";
export const SNAPSHOT = "10000000-0000-4000-8000-000000000002";
export const state = { queries: [] as { sql: string; params: unknown[] }[], connected: true, tokenCalls: 0 };
export class AccessError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
export async function requireCompany(tenant: { organizationId: string }, id: string) {
  if (tenant.organizationId !== "firm-1" || id !== COMPANY) throw new AccessError(404, "Company not found");
  return { id, name: "Offline test company" };
}
export function requireConnectionManager(tenant: { role: string }) {
  if (tenant.role === "MEMBER") throw new AccessError(403, "Not authorized");
}
export async function connectionIdentity() {
  return state.connected ? { integrationId: "integration-1", realmId: "test-realm", sourceIdentity: "a".repeat(64) } : null;
}
export async function auth() { return { userId: "verified-clerk" }; }
export async function getValidAccessToken(): Promise<never> { state.tokenCalls++; throw new Error("Provider calls forbidden in server read tests"); }
export class QboRefreshRevokedError extends Error {}
export const pool = {
  async connect(): Promise<never> { throw new Error("Database mutations forbidden in server read tests"); },
  async query(sql: string, params: unknown[]) {
    state.queries.push({ sql, params });
    if (sql.includes("FROM public.financial_statement_snapshots")) return { rows: [{
      id: SNAPSHOT, captured_at: new Date("2026-10-01T12:00:00Z"), currency: "USD",
      period_start: "2026-09-01", period_end: "2026-09-30", source_generated_at: new Date("2026-10-01T11:59:00Z"), revision: 3,
    }] };
    if (sql.includes("FROM public.financial_statement_lines")) return { rows: [{
      line_key: "account:1", row_kind: "ACCOUNT", qbo_account_id: "1", source_name: "Sales",
      section_code: "Income", reported_amount: "100.12345678", calculated_amount: null, mapping_line: "Revenue",
    }] };
    if (sql.includes("FROM public.financial_sync_jobs")) return { rows: [{
      id: "job", status: "FAILED", attempt_count: 1, error_code: "RECONCILIATION_FAILED",
      available_at: new Date("2026-10-01"), requested_by_user_id: "user-1", max_attempts: 5, lease_expires_at: null,
    }] };
    throw new Error("Unexpected query");
  },
};
