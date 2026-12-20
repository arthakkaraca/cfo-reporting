import "server-only";
import { pool } from "@workspace/db";
import type { AnalyticsSnapshot, BenchmarkSet } from "./engine";

// Additive analytics tables, created on first use like the other feature tables.
export const ANALYTICS_SCHEMA = `
CREATE TABLE IF NOT EXISTS analytics_snapshots (
  company_id uuid PRIMARY KEY REFERENCES companies(id),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  payload jsonb,
  refreshed_at timestamptz,
  last_attempt_at timestamptz,
  last_error text
);
CREATE TABLE IF NOT EXISTS analytics_benchmark_sets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  name text NOT NULL,
  source text NOT NULL DEFAULT '',
  metrics jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS analytics_company_settings (
  company_id uuid PRIMARY KEY REFERENCES companies(id),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  benchmark_set_id uuid REFERENCES analytics_benchmark_sets(id) ON DELETE SET NULL
);
`;
let ready: Promise<void> | null = null;
export function ensureAnalyticsSchema(): Promise<void> {
  ready ??= (async () => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext('analytics-schema'))");
      await client.query(ANALYTICS_SCHEMA);
      await client.query("COMMIT");
    } catch (e) { await client.query("ROLLBACK").catch(() => {}); ready = null; throw e; }
    finally { client.release(); }
  })();
  return ready;
}

export type SnapshotRow = { payload: AnalyticsSnapshot | null; refreshedAt: string | null; lastAttemptAt: string | null; lastError: string | null };
export async function getSnapshot(organizationId: string, companyId: string): Promise<SnapshotRow> {
  await ensureAnalyticsSchema();
  const { rows } = await pool.query("SELECT payload, refreshed_at, last_attempt_at, last_error FROM analytics_snapshots WHERE organization_id = $1 AND company_id = $2", [organizationId, companyId]);
  const r = rows[0];
  return { payload: r?.payload ?? null, refreshedAt: r?.refreshed_at?.toISOString() ?? null, lastAttemptAt: r?.last_attempt_at?.toISOString() ?? null, lastError: r?.last_error ?? null };
}
/** Claims a refresh slot so two refreshes for one company never run at once (a stuck claim expires after 10 minutes). */
export async function claimRefresh(organizationId: string, companyId: string): Promise<boolean> {
  await ensureAnalyticsSchema();
  const { rowCount } = await pool.query(`INSERT INTO analytics_snapshots (company_id, organization_id, last_attempt_at) VALUES ($2, $1, now())
    ON CONFLICT (company_id) DO UPDATE SET last_attempt_at = now()
    WHERE analytics_snapshots.organization_id = $1 AND (analytics_snapshots.last_attempt_at IS NULL OR analytics_snapshots.last_attempt_at < now() - interval '10 minutes'
      OR analytics_snapshots.refreshed_at >= analytics_snapshots.last_attempt_at OR analytics_snapshots.last_error IS NOT NULL)`, [organizationId, companyId]);
  return (rowCount ?? 0) > 0;
}
export async function saveSnapshot(organizationId: string, companyId: string, payload: AnalyticsSnapshot) {
  await pool.query(`UPDATE analytics_snapshots SET payload = $3, refreshed_at = now(), last_error = NULL WHERE organization_id = $1 AND company_id = $2`, [organizationId, companyId, JSON.stringify(payload)]);
}
export async function saveRefreshError(organizationId: string, companyId: string, message: string) {
  await pool.query(`UPDATE analytics_snapshots SET last_error = $3, last_attempt_at = now() - interval '11 minutes' WHERE organization_id = $1 AND company_id = $2`, [organizationId, companyId, message.slice(0, 500)]);
}

export async function listBenchmarkSets(organizationId: string): Promise<BenchmarkSet[]> {
  await ensureAnalyticsSchema();
  const { rows } = await pool.query("SELECT id, name, source, metrics FROM analytics_benchmark_sets WHERE organization_id = $1 ORDER BY name", [organizationId]);
  return rows.map(r => ({ id: r.id, name: r.name, source: r.source, metrics: r.metrics ?? {} }));
}
export async function saveBenchmarkSet(organizationId: string, set: { id?: string; name: string; source: string; metrics: BenchmarkSet["metrics"] }): Promise<string> {
  await ensureAnalyticsSchema();
  if (set.id) {
    const { rows } = await pool.query(`UPDATE analytics_benchmark_sets SET name = $3, source = $4, metrics = $5, updated_at = now() WHERE id = $1 AND organization_id = $2 RETURNING id`,
      [set.id, organizationId, set.name, set.source, JSON.stringify(set.metrics)]);
    if (!rows[0]) throw new Error("benchmark_missing");
    return rows[0].id;
  }
  const { rows } = await pool.query(`INSERT INTO analytics_benchmark_sets (organization_id, name, source, metrics) VALUES ($1,$2,$3,$4) RETURNING id`,
    [organizationId, set.name, set.source, JSON.stringify(set.metrics)]);
  return rows[0].id;
}
export async function deleteBenchmarkSet(organizationId: string, id: string) {
  await ensureAnalyticsSchema();
  await pool.query("DELETE FROM analytics_benchmark_sets WHERE id = $1 AND organization_id = $2", [id, organizationId]);
}
export async function getCompanyBenchmark(organizationId: string, companyId: string): Promise<string | null> {
  await ensureAnalyticsSchema();
  const { rows } = await pool.query("SELECT benchmark_set_id FROM analytics_company_settings WHERE organization_id = $1 AND company_id = $2", [organizationId, companyId]);
  return rows[0]?.benchmark_set_id ?? null;
}
export async function setCompanyBenchmark(organizationId: string, companyId: string, setId: string | null) {
  await ensureAnalyticsSchema();
  if (setId) {
    const { rows } = await pool.query("SELECT 1 FROM analytics_benchmark_sets WHERE id = $1 AND organization_id = $2", [setId, organizationId]);
    if (!rows[0]) throw new Error("benchmark_missing");
  }
  await pool.query(`INSERT INTO analytics_company_settings (company_id, organization_id, benchmark_set_id) VALUES ($1,$2,$3)
    ON CONFLICT (company_id) DO UPDATE SET benchmark_set_id = EXCLUDED.benchmark_set_id WHERE analytics_company_settings.organization_id = $2`, [companyId, organizationId, setId]);
}
/** Companies with a QuickBooks connection whose analytics are missing or older than `hours`, with an owner to act as. */
export async function staleCompanies(hours: number): Promise<{ companyId: string; organizationId: string; organizationName: string; ownerUserId: string }[]> {
  await ensureAnalyticsSchema();
  const { rows } = await pool.query(`
    SELECT c.id AS company_id, c.organization_id, o.name AS organization_name, m.user_id AS owner_user_id
    FROM companies c
    JOIN organizations o ON o.id = c.organization_id
    JOIN qbo_connections q ON q.company_id = c.id
    JOIN LATERAL (SELECT user_id FROM organization_memberships WHERE organization_id = c.organization_id AND role = 'OWNER' ORDER BY created_at LIMIT 1) m ON true
    LEFT JOIN analytics_snapshots s ON s.company_id = c.id
    WHERE q.status IS DISTINCT FROM 'reconnect_required' AND (s.refreshed_at IS NULL OR s.refreshed_at < now() - make_interval(hours => $1))
    ORDER BY s.refreshed_at NULLS FIRST LIMIT 200`, [hours]);
  return rows.map(r => ({ companyId: r.company_id, organizationId: r.organization_id, organizationName: r.organization_name, ownerUserId: r.owner_user_id }));
}
