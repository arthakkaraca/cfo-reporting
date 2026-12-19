import "server-only";
import { pool } from "@workspace/db";

// Report-pack tables are additive and self-contained: they reference existing
// organizations/companies but change no existing table. They are created on
// first use (idempotent), so no separate migration step is required.
// The same SQL is in lib/db/migrations/report-packs.sql for review.
export const REPORT_PACK_SCHEMA = `
CREATE TABLE IF NOT EXISTS report_google_connections (
  organization_id uuid PRIMARY KEY REFERENCES organizations(id),
  google_email text,
  encrypted_refresh_token text NOT NULL,
  root_folder_id text,
  connected_by_user_id uuid,
  connected_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS report_company_folders (
  company_id uuid PRIMARY KEY REFERENCES companies(id),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  folder_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS report_pack_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  company_id uuid NOT NULL REFERENCES companies(id),
  month text NOT NULL,
  basis text NOT NULL,
  status text NOT NULL CHECK (status IN ('running','succeeded','failed')),
  spreadsheet_id text,
  spreadsheet_url text,
  error text,
  created_by_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX IF NOT EXISTS report_pack_runs_company_idx ON report_pack_runs (company_id, created_at DESC);
CREATE TABLE IF NOT EXISTS report_pack_snapshots (
  run_id uuid PRIMARY KEY REFERENCES report_pack_runs(id),
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS dashboard_publications (
  company_id uuid NOT NULL REFERENCES companies(id),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  month text NOT NULL,
  run_id uuid NOT NULL REFERENCES report_pack_runs(id),
  commentary text,
  published_by_user_id uuid,
  published_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, month)
);
CREATE TABLE IF NOT EXISTS client_access (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  company_id uuid NOT NULL REFERENCES companies(id),
  email text NOT NULL,
  clerk_user_id text,
  invited_by_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  accepted_at timestamptz,
  revoked_at timestamptz,
  UNIQUE (company_id, email)
);
CREATE INDEX IF NOT EXISTS client_access_email_idx ON client_access (email);
`;

let ready: Promise<void> | null = null;
export function ensureReportPackSchema(): Promise<void> {
  ready ??= (async () => {
    const client = await pool.connect();
    try {
      // Serialize concurrent first-use creation across app instances.
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext('report-pack-schema'))");
      await client.query(REPORT_PACK_SCHEMA);
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      ready = null;
      throw e;
    } finally { client.release(); }
  })();
  return ready;
}

export type GoogleConnection = { email: string | null; encryptedRefreshToken: string; rootFolderId: string | null; connectedAt: Date };
export async function getGoogleConnection(organizationId: string): Promise<GoogleConnection | null> {
  await ensureReportPackSchema();
  const { rows } = await pool.query(`SELECT google_email, encrypted_refresh_token, root_folder_id, connected_at
    FROM report_google_connections WHERE organization_id = $1`, [organizationId]);
  const r = rows[0];
  return r ? { email: r.google_email, encryptedRefreshToken: r.encrypted_refresh_token, rootFolderId: r.root_folder_id, connectedAt: r.connected_at } : null;
}
export async function saveGoogleConnection(organizationId: string, userId: string, email: string | null, encryptedRefreshToken: string, rootFolderId: string) {
  await ensureReportPackSchema();
  await pool.query(`INSERT INTO report_google_connections (organization_id, google_email, encrypted_refresh_token, root_folder_id, connected_by_user_id)
    VALUES ($1,$2,$3,$4,$5)
    ON CONFLICT (organization_id) DO UPDATE SET google_email = EXCLUDED.google_email, encrypted_refresh_token = EXCLUDED.encrypted_refresh_token,
      root_folder_id = EXCLUDED.root_folder_id, connected_by_user_id = EXCLUDED.connected_by_user_id, updated_at = now()`,
    [organizationId, email, encryptedRefreshToken, rootFolderId, userId]);
  // A new Google account cannot see folders created by the previous one.
  await pool.query("DELETE FROM report_company_folders WHERE organization_id = $1", [organizationId]);
}
export async function setRootFolder(organizationId: string, folderId: string) {
  await pool.query("UPDATE report_google_connections SET root_folder_id = $2, updated_at = now() WHERE organization_id = $1", [organizationId, folderId]);
  await pool.query("DELETE FROM report_company_folders WHERE organization_id = $1", [organizationId]);
}
export async function deleteGoogleConnection(organizationId: string) {
  await ensureReportPackSchema();
  await pool.query("DELETE FROM report_company_folders WHERE organization_id = $1", [organizationId]);
  await pool.query("DELETE FROM report_google_connections WHERE organization_id = $1", [organizationId]);
}
export async function getCompanyFolder(organizationId: string, companyId: string): Promise<string | null> {
  const { rows } = await pool.query("SELECT folder_id FROM report_company_folders WHERE organization_id = $1 AND company_id = $2", [organizationId, companyId]);
  return rows[0]?.folder_id ?? null;
}
export async function saveCompanyFolder(organizationId: string, companyId: string, folderId: string) {
  await pool.query(`INSERT INTO report_company_folders (company_id, organization_id, folder_id) VALUES ($1,$2,$3)
    ON CONFLICT (company_id) DO UPDATE SET folder_id = EXCLUDED.folder_id, organization_id = EXCLUDED.organization_id`, [companyId, organizationId, folderId]);
}

export type PackRun = { id: string; month: string; basis: string; status: "running" | "succeeded" | "failed"; spreadsheetUrl: string | null; error: string | null; createdAt: string; finishedAt: string | null; hasSnapshot: boolean; published: boolean };
const runRow = (r: Record<string, any>): PackRun => ({ id: r.id, month: r.month, basis: r.basis, status: r.status, spreadsheetUrl: r.spreadsheet_url,
  error: r.error, createdAt: r.created_at.toISOString(), finishedAt: r.finished_at?.toISOString() ?? null,
  hasSnapshot: !!r.has_snapshot, published: !!r.published });

export async function startRun(organizationId: string, companyId: string, userId: string, month: string, basis: string): Promise<string | null> {
  await ensureReportPackSchema();
  // Stale 'running' rows (crashed requests) stop blocking after 10 minutes.
  await pool.query(`UPDATE report_pack_runs SET status = 'failed', error = 'Generation did not finish.', finished_at = now()
    WHERE company_id = $1 AND status = 'running' AND created_at < now() - interval '10 minutes'`, [companyId]);
  const { rows } = await pool.query(`INSERT INTO report_pack_runs (organization_id, company_id, month, basis, status, created_by_user_id)
    SELECT $1,$2,$3,$4,'running',$5
    WHERE NOT EXISTS (SELECT 1 FROM report_pack_runs WHERE company_id = $2 AND status = 'running')
    RETURNING id`, [organizationId, companyId, month, basis, userId]);
  return rows[0]?.id ?? null;
}
export async function finishRun(id: string, result: { spreadsheetId: string; url: string } | { error: string }) {
  if ("error" in result) await pool.query("UPDATE report_pack_runs SET status = 'failed', error = $2, finished_at = now() WHERE id = $1", [id, result.error.slice(0, 500)]);
  else await pool.query("UPDATE report_pack_runs SET status = 'succeeded', spreadsheet_id = $2, spreadsheet_url = $3, finished_at = now() WHERE id = $1", [id, result.spreadsheetId, result.url]);
}
export async function listRuns(organizationId: string, companyId: string): Promise<PackRun[]> {
  await ensureReportPackSchema();
  const { rows } = await pool.query(`SELECT r.*, (s.run_id IS NOT NULL) AS has_snapshot, (p.run_id IS NOT NULL) AS published
    FROM report_pack_runs r
    LEFT JOIN report_pack_snapshots s ON s.run_id = r.id
    LEFT JOIN dashboard_publications p ON p.run_id = r.id AND p.company_id = r.company_id
    WHERE r.organization_id = $1 AND r.company_id = $2 ORDER BY r.created_at DESC LIMIT 50`, [organizationId, companyId]);
  return rows.map(runRow);
}

/** The newest Sheet generated for this company, month and basis choice, if any. */
export async function findPreviousSheet(organizationId: string, companyId: string, month: string, basis: string): Promise<string | null> {
  const { rows } = await pool.query(`SELECT spreadsheet_id FROM report_pack_runs
    WHERE organization_id = $1 AND company_id = $2 AND month = $3 AND basis = $4 AND status = 'succeeded' AND spreadsheet_id IS NOT NULL
    ORDER BY created_at DESC LIMIT 1`, [organizationId, companyId, month, basis]);
  return rows[0]?.spreadsheet_id ?? null;
}

export async function saveSnapshot(runId: string, payload: unknown) {
  await pool.query("INSERT INTO report_pack_snapshots (run_id, payload) VALUES ($1, $2) ON CONFLICT (run_id) DO UPDATE SET payload = EXCLUDED.payload", [runId, JSON.stringify(payload)]);
}
