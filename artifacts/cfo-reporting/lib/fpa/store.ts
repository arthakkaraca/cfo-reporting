import "server-only";
import { pool } from "@workspace/db";
import { ensureReportPackSchema } from "../report-packs/store";
import type { BudgetLine, Drivers, MonthlyByAccount, ScenarioKey } from "./engine";

// Additive FP&A tables, created on first use like the report-pack tables.
export const FPA_SCHEMA = `
CREATE TABLE IF NOT EXISTS fpa_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  company_id uuid NOT NULL REFERENCES companies(id),
  fiscal_year integer NOT NULL,
  fy_start_month integer NOT NULL CHECK (fy_start_month BETWEEN 1 AND 12),
  budget jsonb NOT NULL DEFAULT '[]',
  scenarios jsonb NOT NULL DEFAULT '{}',
  actuals jsonb,
  actuals_refreshed_at timestamptz,
  spreadsheet_id text,
  spreadsheet_url text,
  forecast_from text,
  forecast_to text,
  created_by_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, fiscal_year)
);
ALTER TABLE fpa_plans ADD COLUMN IF NOT EXISTS forecast_from text;
ALTER TABLE fpa_plans ADD COLUMN IF NOT EXISTS forecast_to text;
CREATE TABLE IF NOT EXISTS fpa_publications (
  company_id uuid PRIMARY KEY REFERENCES companies(id),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  plan_id uuid NOT NULL REFERENCES fpa_plans(id),
  payload jsonb NOT NULL,
  commentary text,
  published_by_user_id uuid,
  published_at timestamptz NOT NULL DEFAULT now()
);
`;
let ready: Promise<void> | null = null;
export function ensureFpaSchema(): Promise<void> {
  ready ??= (async () => {
    await ensureReportPackSchema();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext('fpa-schema'))");
      await client.query(FPA_SCHEMA);
      await client.query("COMMIT");
    } catch (e) { await client.query("ROLLBACK").catch(() => {}); ready = null; throw e; }
    finally { client.release(); }
  })();
  return ready;
}

/** QuickBooks figures saved by "Refresh actuals", so pages open without QuickBooks calls. */
export type ActualsSnapshot = {
  refreshedAt: string; basis: "Cash" | "Accrual"; currency: string;
  current: MonthlyByAccount;      // this fiscal year's 12 months (values null after the last closed month)
  prior: MonthlyByAccount;        // last fiscal year's 12 months
  closedMonths: number;           // months of the current fiscal year that are closed (0-12)
  lastClosedMonth: string | null; // YYYY-MM, may be in the prior fiscal year
  balances: { cash: number; ar: number; ap: number; asOf: string } | null;
};
export type Plan = {
  id: string; companyId: string; fiscalYear: number; fyStartMonth: number;
  budget: BudgetLine[]; scenarios: Partial<Record<ScenarioKey, Drivers>>;
  actuals: ActualsSnapshot | null; spreadsheetUrl: string | null; spreadsheetId: string | null; updatedAt: string;
  range: { from: string; to: string } | null; // chosen forecast period; null = the 12 months after the last closed month
};
const row = (r: Record<string, any>): Plan => ({ id: r.id, companyId: r.company_id, fiscalYear: r.fiscal_year, fyStartMonth: r.fy_start_month,
  budget: r.budget ?? [], scenarios: r.scenarios ?? {}, actuals: r.actuals ?? null, spreadsheetUrl: r.spreadsheet_url, spreadsheetId: r.spreadsheet_id,
  updatedAt: r.updated_at.toISOString(), range: r.forecast_from && r.forecast_to ? { from: r.forecast_from, to: r.forecast_to } : null });

export async function listPlanYears(organizationId: string, companyId: string): Promise<number[]> {
  await ensureFpaSchema();
  const { rows } = await pool.query("SELECT fiscal_year FROM fpa_plans WHERE organization_id = $1 AND company_id = $2 ORDER BY fiscal_year DESC", [organizationId, companyId]);
  return rows.map(r => r.fiscal_year as number);
}
export async function getPlan(organizationId: string, companyId: string, fiscalYear: number): Promise<Plan | null> {
  await ensureFpaSchema();
  const { rows } = await pool.query("SELECT * FROM fpa_plans WHERE organization_id = $1 AND company_id = $2 AND fiscal_year = $3", [organizationId, companyId, fiscalYear]);
  return rows[0] ? row(rows[0]) : null;
}
export async function createPlan(organizationId: string, companyId: string, userId: string, fiscalYear: number, fyStartMonth: number,
  budget: BudgetLine[], scenarios: Plan["scenarios"], actuals: ActualsSnapshot): Promise<Plan> {
  await ensureFpaSchema();
  const { rows } = await pool.query(`INSERT INTO fpa_plans (organization_id, company_id, fiscal_year, fy_start_month, budget, scenarios, actuals, actuals_refreshed_at, created_by_user_id)
    VALUES ($1,$2,$3,$4,$5,$6,$7,now(),$8) ON CONFLICT (company_id, fiscal_year) DO NOTHING RETURNING *`,
    [organizationId, companyId, fiscalYear, fyStartMonth, JSON.stringify(budget), JSON.stringify(scenarios), JSON.stringify(actuals), userId]);
  if (!rows[0]) throw new Error("plan_exists");
  return row(rows[0]);
}
export async function updatePlan(planId: string, organizationId: string, patch: { budget?: BudgetLine[]; scenarios?: Plan["scenarios"]; actuals?: ActualsSnapshot; sheet?: { id: string; url: string }; range?: Plan["range"] }) {
  const sets: string[] = [], values: unknown[] = [planId, organizationId];
  const add = (sql: string, v: unknown) => { values.push(v); sets.push(sql.replace("?", `$${values.length}`)); };
  if (patch.budget) add("budget = ?", JSON.stringify(patch.budget));
  if (patch.scenarios) add("scenarios = ?", JSON.stringify(patch.scenarios));
  if (patch.actuals) { add("actuals = ?", JSON.stringify(patch.actuals)); sets.push("actuals_refreshed_at = now()"); }
  if (patch.sheet) { add("spreadsheet_id = ?", patch.sheet.id); add("spreadsheet_url = ?", patch.sheet.url); }
  if (patch.range !== undefined) { add("forecast_from = ?", patch.range?.from ?? null); add("forecast_to = ?", patch.range?.to ?? null); }
  if (!sets.length) return;
  await pool.query(`UPDATE fpa_plans SET ${sets.join(", ")}, updated_at = now() WHERE id = $1 AND organization_id = $2`, values);
}
export async function publishPlan(organizationId: string, companyId: string, planId: string, userId: string, payload: unknown, commentary: string | null) {
  await pool.query(`INSERT INTO fpa_publications (company_id, organization_id, plan_id, payload, commentary, published_by_user_id) VALUES ($1,$2,$3,$4,$5,$6)
    ON CONFLICT (company_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, payload = EXCLUDED.payload, commentary = EXCLUDED.commentary,
      published_by_user_id = EXCLUDED.published_by_user_id, published_at = now()`, [companyId, organizationId, planId, JSON.stringify(payload), commentary, userId]);
}
export async function unpublishPlan(organizationId: string, companyId: string) {
  await pool.query("DELETE FROM fpa_publications WHERE company_id = $1 AND organization_id = $2", [companyId, organizationId]);
}
export async function getPublication(organizationId: string, companyId: string): Promise<{ planId: string; payload: unknown; commentary: string | null; publishedAt: string } | null> {
  await ensureFpaSchema();
  const { rows } = await pool.query("SELECT plan_id, payload, commentary, published_at FROM fpa_publications WHERE company_id = $1 AND organization_id = $2", [companyId, organizationId]);
  return rows[0] ? { planId: rows[0].plan_id, payload: rows[0].payload, commentary: rows[0].commentary, publishedAt: rows[0].published_at.toISOString() } : null;
}
export async function activeClientEmails(organizationId: string, companyId: string): Promise<string[]> {
  const { rows } = await pool.query("SELECT email FROM client_access WHERE organization_id = $1 AND company_id = $2 AND revoked_at IS NULL", [organizationId, companyId]);
  return rows.map(r => r.email as string);
}
