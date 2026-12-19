import "server-only";
import { auth } from "@clerk/nextjs/server";
import { createHash, randomUUID } from "node:crypto";
import { pool } from "@workspace/db";
import { z } from "zod";
import { AccessError, requireCompany, requireConnectionManager, type Tenant } from "../tenant";
import { AccountingError } from "../accounting/errors";
import { getValidAccessToken } from "../qbo/token-store";
import { QboRefreshRevokedError } from "../qbo/oauth";
import { connectionIdentity } from "./service";
import { completedMonth, validateMonth } from "./periods";
import { qboFinancialReader, reportPreferences } from "./qbo-reports";
import { FinancialWorker } from "./worker/service";
import { CommitOutcomeUnknown, PostgresWorkerStore } from "./worker/postgres-store";
import { WorkerError } from "./worker/policy";
import { runMonthlyJob } from "./monthly-runner";
import type { MonthlyView } from "./monthly-types";

const selection = z.object({
  month: z.string().default(() => completedMonth()), basis: z.enum(["Cash", "Accrual"]).default("Accrual"),
  type: z.enum(["PROFIT_AND_LOSS", "BALANCE_SHEET"]).default("PROFIT_AND_LOSS"),
  snapshotId: z.string().uuid().optional(),
}).strict();
const refresh = selection.omit({ snapshotId: true }).extend({ requestKey: z.string().uuid(), jobId: z.string().uuid().optional() });
export function monthlyLiveEnabled() {
  // Separate, explicit operational approval. Never enable via browser input.
  return process.env.NODE_ENV === "development" && process.env.CFO_MONTHLY_QBO_APPROVED === "true";
}
function selected(input: unknown) {
  const parsed = selection.safeParse(input);
  if (!parsed.success) throw new AccountingError(400, "invalid_statement_request", "Select a company, reporting month, accounting basis and statement.");
  validateMonth(parsed.data.month);
  return parsed.data;
}
export async function getMonthlyView(tenant: Tenant, companyId: string, input: unknown): Promise<MonthlyView> {
  const options = selected(input), company = await requireCompany(tenant, companyId);
  const identity = await connectionIdentity(tenant, companyId);
  const view: MonthlyView = { company: { id: company.id, name: company.name }, ...options,
    canRefresh: tenant.role !== "MEMBER", liveEnabled: monthlyLiveEnabled(), connected: !!identity,
    snapshot: null, lines: [], history: [], jobs: [] };
  if (!identity) return view;
  const parameters = [tenant.organizationId, companyId, identity.integrationId, identity.sourceIdentity,
    options.type, options.basis, `${options.month}-01`];
  // No provider requests or token refreshes on GET. Only fully published jobs
  // count as usable; a failed/partial newer refresh never hides previous data.
  const history = await pool.query(`SELECT s.id,s.captured_at,s.currency,s.period_start::text,s.period_end::text,
      s.source_generated_at,row_number() OVER(ORDER BY s.captured_at,s.id)::integer AS revision
    FROM public.financial_statement_snapshots s
    JOIN public.financial_sync_jobs j ON j.id=s.job_id AND j.organization_id=s.organization_id
      AND j.company_id=s.company_id AND j.integration_id=s.integration_id AND j.source_identity=s.source_identity
    WHERE s.organization_id=$1 AND s.company_id=$2 AND s.integration_id=$3 AND s.source_identity=$4
      AND s.statement_type=$5 AND s.accounting_basis=$6 AND s.period_month=$7::date
      AND s.period_kind=CASE WHEN $5='BALANCE_SHEET' THEN 'AS_OF' ELSE 'MONTHLY' END
      AND s.quality_status='RECONCILED' AND j.status='SUCCEEDED'
      AND s.job_attempt=j.attempt_count AND s.lease_generation=j.lease_generation
    ORDER BY s.captured_at DESC,s.id DESC LIMIT 100`, parameters);
  view.history = history.rows.map(r => ({ id: r.id, capturedAt: r.captured_at.toISOString() }));
  const snapshot = options.snapshotId ? history.rows.find(r => r.id === options.snapshotId) : history.rows[0];
  if (options.snapshotId && !snapshot) throw new AccountingError(409, "snapshot_unavailable", "This revision is not available for the selected company, month, basis and source.");
  if (snapshot) {
    const mappingTable = options.type === "BALANCE_SHEET" ? "balance_sheet_account_mappings" : "account_mappings";
    // Identifiers come from this fixed allowlist, never user SQL.
    const lines = await pool.query(`SELECT l.line_key,l.row_kind,l.qbo_account_id,l.source_name,l.section_code,
        l.reported_amount::text,l.calculated_amount::text,rl.name AS mapping_line
      FROM public.financial_statement_lines l
      LEFT JOIN public.accounts a ON a.company_id=l.company_id AND a.integration_id=l.integration_id
        AND a.qbo_account_id=l.qbo_account_id
      LEFT JOIN public.${mappingTable} m ON m.company_id=a.company_id AND m.account_id=a.id
      LEFT JOIN public.report_templates t ON t.id=m.template_id AND t.organization_id=l.organization_id
        AND t.report_type=l.statement_type
      LEFT JOIN public.report_lines rl ON rl.id=m.report_line_id AND rl.template_id=t.id
      WHERE l.snapshot_id=$1 AND l.organization_id=$2 AND l.company_id=$3 AND l.integration_id=$4
      ORDER BY l.line_ordinal`, [snapshot.id, tenant.organizationId, companyId, identity.integrationId]);
    view.snapshot = { id: snapshot.id, capturedAt: snapshot.captured_at.toISOString(),
      sourceGeneratedAt: snapshot.source_generated_at.toISOString(), currency: snapshot.currency,
      periodStart: snapshot.period_start, periodEnd: snapshot.period_end, revision: snapshot.revision };
    view.lines = lines.rows.map(l => ({ key: l.line_key, kind: l.row_kind, accountId: l.qbo_account_id,
      name: l.source_name, section: l.section_code, amount: l.reported_amount,
      reportedAmount: l.reported_amount, calculatedAmount: l.calculated_amount, mappingLine: l.mapping_line ?? null }));
  }
  const jobs = await pool.query(`SELECT id,status,attempt_count,error_code,available_at,requested_by_user_id,
      max_attempts,lease_expires_at
    FROM public.financial_sync_jobs WHERE organization_id=$1 AND company_id=$2 AND integration_id=$3
      AND source_identity=$4 AND statement_type=$5 AND requested_basis=$6 AND reporting_month=$7::date
    ORDER BY created_at DESC,id DESC LIMIT 10`, parameters);
  view.jobs = jobs.rows.map(j => ({ id: j.id, status: j.status, attempt: j.attempt_count,
    errorCode: j.error_code, availableAt: j.available_at.toISOString(),
    canRetry: tenant.role !== "MEMBER" && j.requested_by_user_id === tenant.userId &&
      j.attempt_count < j.max_attempts && (
        (["QUEUED", "RETRY_WAIT"].includes(j.status) && j.available_at.getTime() <= Date.now()) ||
        (j.status === "RUNNING" && j.lease_expires_at && j.lease_expires_at.getTime() <= Date.now())
      ) }));
  return view;
}

export async function refreshMonthlyStatements(tenant: Tenant, companyId: string, input: unknown): Promise<MonthlyView> {
  requireConnectionManager(tenant);
  await requireCompany(tenant, companyId);
  const parsed = refresh.safeParse(input);
  if (!parsed.success) throw new AccountingError(400, "invalid_statement_request", "Invalid monthly synchronization request.");
  const options = selected({ month: parsed.data.month, basis: parsed.data.basis, type: parsed.data.type });
  if (!monthlyLiveEnabled()) throw new AccountingError(409, "live_sync_not_approved",
    "Live QuickBooks statement retrieval is disabled pending separate approval. Saved statements remain available.");
  const { userId: clerkId } = await auth();
  if (!clerkId) throw new AccessError(401, "Sign in to continue.");
  const identity = await connectionIdentity(tenant, companyId);
  if (!identity) throw new AccountingError(409, "qbo_not_connected", "Connect this company's QuickBooks sandbox before synchronizing.");
  const requestKey = createHash("sha256").update(`${companyId}:${options.month}:${options.basis}:${options.type}:${parsed.data.requestKey}`).digest("hex");
  const client = await pool.connect();
  let committing = false, discard = false, jobId: string;
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout='500ms'");
    await client.query("SET LOCAL statement_timeout='4500ms'");
    await client.query("SET LOCAL idle_in_transaction_session_timeout='5s'");
    // Current DB membership/source, locked independently of browser/tenant fields.
    const authority = await client.query(`SELECT u.id FROM public.users u
      JOIN public.organization_memberships m ON m.user_id=u.id
      JOIN public.companies c ON c.organization_id=m.organization_id
      JOIN public.integrations i ON i.company_id=c.id AND i.provider='QUICKBOOKS_ONLINE'
      JOIN public.qbo_connections q ON q.company_id=c.id AND q.integration_id=i.id
      WHERE u.clerk_id=$1 AND u.id=$2 AND m.organization_id=$3 AND c.id=$4 AND i.id=$5
        AND m.role IN ('OWNER','ADMIN') AND encode(sha256(convert_to(q.realm_id,'UTF8')),'hex')=$6
      FOR SHARE OF u,m,c,i,q`, [clerkId, tenant.userId, tenant.organizationId, companyId, identity.integrationId, identity.sourceIdentity]);
    if (authority.rowCount !== 1) throw new AccessError(403, "Company authorization or connection changed. Reload before synchronizing.");
    if (parsed.data.jobId) {
      const job = await client.query(`SELECT id FROM public.financial_sync_jobs
        WHERE id=$1 AND organization_id=$2 AND company_id=$3 AND integration_id=$4 AND source_identity=$5
          AND statement_type=$6 AND reporting_month=$7::date AND requested_basis=$8 AND requested_by_user_id=$9`,
      [parsed.data.jobId, tenant.organizationId, companyId, identity.integrationId, identity.sourceIdentity,
        options.type, `${options.month}-01`, options.basis, tenant.userId]);
      if (!job.rows[0]) throw new AccessError(404, "Financial job not found.");
      jobId = job.rows[0].id;
    } else {
      const inserted = await client.query(`INSERT INTO public.financial_sync_jobs
        (batch_id,organization_id,company_id,integration_id,source_identity,statement_type,reporting_month,
          requested_basis,requested_by_user_id,trigger_kind,request_key)
        VALUES ($1,$2,$3,$4,$5,$6,$7::date,$8,$9,'MANUAL',$10)
        ON CONFLICT (organization_id,requested_by_user_id,request_key) DO NOTHING RETURNING id`,
      [randomUUID(), tenant.organizationId, companyId, identity.integrationId, identity.sourceIdentity,
        options.type, `${options.month}-01`, options.basis, tenant.userId, requestKey]);
      const existing = inserted.rows[0] ? inserted : await client.query(`SELECT id FROM public.financial_sync_jobs
        WHERE organization_id=$1 AND requested_by_user_id=$2 AND request_key=$3 AND company_id=$4
          AND integration_id=$5 AND source_identity=$6 AND statement_type=$7 AND reporting_month=$8::date AND requested_basis=$9`,
      [tenant.organizationId, tenant.userId, requestKey, companyId, identity.integrationId, identity.sourceIdentity,
        options.type, `${options.month}-01`, options.basis]);
      if (!existing.rows[0]) throw new AccountingError(409, "request_conflict", "This request no longer matches the current source.");
      jobId = existing.rows[0].id;
      if (!inserted.rows[0]) {
        // Idempotent resubmission is read-only. An explicit job retry is separate.
        committing = true; await client.query("COMMIT");
        return getMonthlyView(tenant, companyId, options);
      }
    }
    committing = true; await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    if (committing) { discard = true; throw new CommitOutcomeUnknown(); }
    throw error;
  } finally { client.release(discard); }
  const worker = new FinancialWorker(new PostgresWorkerStore(pool));
  try {
    await runMonthlyJob(worker, clerkId, jobId!, options.month, options.basis, options.type, async () => {
      const reader = await qboFinancialReader(identity.realmId, async rejected => {
        try { return await getValidAccessToken(tenant, companyId, rejected); }
        catch (error) {
          if (error instanceof QboRefreshRevokedError) throw new AccountingError(409, "qbo_reconnect_required", "Reconnect QuickBooks; saved reports are preserved.");
          throw error;
        }
      });
      const preferences = reportPreferences(await reader("preferences"));
      return { reader, fiscalStart: preferences.fiscalYearStartMonth };
    });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "23505"
      && "constraint" in error && error.constraint === "fin_job_one_running_company_idx") {
      throw new AccountingError(409, "financial_company_busy", "Another financial job is running for this company. The queued request can be retried after it finishes.");
    }
    if (error instanceof WorkerError) {
      if (error.code === "COMMIT_OUTCOME_UNKNOWN") throw new AccountingError(503, error.code,
        "The commit outcome is uncertain. Read the saved job status before taking any further action; do not automatically repeat the refresh.");
      throw new AccountingError(409, error.code, "The worker could not retain publication authority. Read job status; existing snapshots remain intact.");
    }
    throw error;
  }
  return getMonthlyView(tenant, companyId, options);
}
