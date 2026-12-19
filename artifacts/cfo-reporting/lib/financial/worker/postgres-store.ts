import { randomUUID } from "node:crypto";
import type { PgPool as Pool, PgPoolClient as PoolClient } from "@workspace/db";
import { expectedPeriods, type Statement } from "./bundle";
import { workerPolicy, invariant, WorkerError, type Basis, type Failure, type Job, type Lease, type Status } from "./policy";
import type { WorkerStore, WorkerTransaction } from "./service";

export class CommitOutcomeUnknown extends WorkerError {
  constructor() { super("COMMIT_OUTCOME_UNKNOWN"); }
}

// No pool construction, environment lookup, startup, timer loop or provider IO.
// Construction is inert; every command uses the explicitly supplied pool.
export class PostgresWorkerStore implements WorkerStore {
  constructor(private readonly pool: Pick<Pool, "connect">) {}
  async transaction<T>(work: (tx: WorkerTransaction) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    const started = performance.now();
    let destroyed = false, committing = false;
    const check = () => invariant(!destroyed && performance.now() - started < workerPolicy.transactionMs, "PUBLICATION_TRANSACTION_TIMEOUT");
    const timer = setTimeout(() => {
      destroyed = true;
      client.release(true); // close the socket: do not return an open tx to pool
    }, workerPolicy.transactionMs);
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL lock_timeout = '500ms'");
      await client.query("SET LOCAL statement_timeout = '4500ms'");
      await client.query("SET LOCAL idle_in_transaction_session_timeout = '1000ms'");
      const result = await work(new PgTransaction(client, check));
      check();
      committing = true;
      await client.query("COMMIT");
      check();
      return result;
    } catch (error) {
      if (!destroyed) {
        try { await client.query("ROLLBACK"); } catch {
          if (!destroyed) { destroyed = true; client.release(true); }
        }
      }
      // A disconnected/timed-out COMMIT may already be durable. Never label it
      // a known rollback or rerun provider/publication work automatically.
      if (committing) throw new CommitOutcomeUnknown();
      throw error;
    } finally {
      clearTimeout(timer);
      if (!destroyed) client.release();
    }
  }
}

class PgTransaction implements WorkerTransaction {
  private authorizedJob: Job | null = null;
  private complete = false;
  constructor(private readonly client: PoolClient, private readonly check: () => void) {}
  private async query(text: string, values: unknown[] = []) {
    this.check();
    const result = await this.client.query(text, values);
    this.check();
    return result;
  }
  async now() {
    const r = await this.query("SELECT extract(epoch FROM clock_timestamp()) * 1000 AS now");
    return Number(r.rows[0].now);
  }
  async lockAuthorizedJob(clerkId: string, jobId: string): Promise<Job | null> {
    invariant(!this.authorizedJob, "ONE_JOB_PER_TRANSACTION");
    invariant(typeof clerkId === "string" && clerkId.length > 0 &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(jobId), "INVALID_IDENTITY");
    // SKIP LOCKED means one worker gets a job; another never waits with a
    // remembered lease. Authorization is checked again after acquiring the lock.
    const locked = await this.query(`SELECT j.*,
      j.reporting_month::text AS month_text, j.lease_generation::text AS generation_text,
      extract(epoch FROM j.lease_expires_at)*1000 AS expires_ms,
      extract(epoch FROM j.available_at)*1000 AS available_ms
      FROM public.financial_sync_jobs j
      WHERE j.id=$1 AND EXISTS (
        SELECT 1 FROM public.users u JOIN public.organization_memberships m ON m.user_id=u.id
        WHERE u.clerk_id=$2 AND u.id=j.requested_by_user_id
          AND m.organization_id=j.organization_id AND m.role IN ('OWNER','ADMIN'))
      FOR UPDATE OF j SKIP LOCKED`, [jobId, clerkId]);
    if (!locked.rows[0]) {
      // Return null for busy, absent, revoked, or foreign jobs without disclosure.
      return null;
    }
    const j = locked.rows[0];
    const authority = await this.query(`SELECT u.id, q.realm_id
      FROM public.users u
      JOIN public.organization_memberships m ON m.user_id=u.id AND m.organization_id=$3
      JOIN public.companies c ON c.id=$4 AND c.organization_id=m.organization_id
      JOIN public.integrations i ON i.id=$5 AND i.company_id=c.id AND i.provider='QUICKBOOKS_ONLINE'
      JOIN public.qbo_connections q ON q.integration_id=i.id AND q.company_id=c.id
      WHERE u.clerk_id=$1 AND u.id=$2 AND m.role IN ('OWNER','ADMIN')
        AND encode(sha256(convert_to(q.realm_id,'UTF8')),'hex')=$6
      FOR SHARE OF u,m,c,i,q`,
    [clerkId, j.requested_by_user_id, j.organization_id, j.company_id, j.integration_id, j.source_identity]);
    invariant(authority.rows.length === 1, "AUTHORITY_OR_SOURCE_CHANGED");
    // Share the realm lock namespace with QBO reconnect/refresh. Fail fast to
    // avoid inverting a provider lock while holding membership/job row locks.
    const locks = await this.query(`SELECT
      pg_try_advisory_xact_lock(hashtextextended($1::text,0)) AS realm_lock,
      pg_try_advisory_xact_lock(hashtextextended($2::text,624910002)) AS company_lock`,
    [authority.rows[0].realm_id, j.company_id]);
    invariant(locks.rows[0].realm_lock && locks.rows[0].company_lock, "WORKER_BUSY");
    this.authorizedJob = {
      id: j.id, organizationId: j.organization_id, companyId: j.company_id,
      integrationId: j.integration_id, requestedByUserId: j.requested_by_user_id,
      sourceIdentity: j.source_identity, statementType: j.statement_type,
      reportingMonth: j.month_text, requestedBasis: j.requested_basis, accountingBasis: j.accounting_basis,
      status: j.status, attemptCount: j.attempt_count, maxAttempts: j.max_attempts,
      availableAt: Number(j.available_ms), leaseId: j.lease_id,
      leaseGeneration: BigInt(j.generation_text),
      leaseExpiresAt: j.expires_ms === null ? null : Number(j.expires_ms),
    };
    return this.authorizedJob;
  }
  private context(job: Job) { invariant(this.authorizedJob === job, "UNAUTHORIZED_WORKER_TRANSACTION"); }
  async claim(job: Job, basis: Basis, lease: Lease) {
    this.context(job);
    const r = await this.query(`UPDATE public.financial_sync_jobs j SET
      status='RUNNING', attempt_count=attempt_count+1, lease_generation=lease_generation+1,
      lease_id=$2, lease_expires_at=clock_timestamp()+interval '120 seconds',
      accounting_basis=coalesce(accounting_basis,$3), started_at=clock_timestamp(),
      finished_at=NULL, error_code=NULL, error_message=NULL, updated_at=clock_timestamp()
      WHERE j.id=$1 AND j.organization_id=$4 AND j.company_id=$5
        AND j.lease_generation=$6::bigint AND j.attempt_count=$7
        AND j.attempt_count<j.max_attempts
        AND (j.requested_basis IS NULL OR j.requested_basis=$3)
        AND (j.accounting_basis IS NULL OR j.accounting_basis=$3)
        AND ((j.status IN ('QUEUED','RETRY_WAIT') AND j.available_at<=clock_timestamp())
          OR (j.status='RUNNING' AND j.lease_expires_at<=clock_timestamp()))
        AND NOT EXISTS (SELECT 1 FROM public.financial_sync_jobs other
          WHERE other.company_id=j.company_id AND other.id<>j.id AND other.status='RUNNING')
      RETURNING lease_generation::text, attempt_count`,
    [job.id, lease.id, basis, job.organizationId, job.companyId, job.leaseGeneration.toString(), job.attemptCount]);
    invariant(r.rowCount === 1 && BigInt(r.rows[0].lease_generation) === lease.generation &&
      r.rows[0].attempt_count === lease.attempt, "CLAIM_CONFLICT");
  }
  async finish(job: Job, lease: Lease, status: Status, failure: Failure | null, delay: number) {
    this.context(job);
    invariant(status !== "SUCCEEDED" || this.complete, "INCOMPLETE_STORED_BUNDLE");
    invariant(["SUCCEEDED", "RETRY_WAIT", "RECONNECT_REQUIRED", "FAILED", "CANCELLED"].includes(status), "INVALID_TRANSITION");
    const r = await this.query(`UPDATE public.financial_sync_jobs SET
      status=$8, lease_id=NULL, lease_expires_at=NULL, updated_at=clock_timestamp(),
      finished_at=CASE WHEN $8 IN ('SUCCEEDED','FAILED','CANCELLED') THEN clock_timestamp() ELSE NULL END,
      available_at=CASE WHEN $8='RETRY_WAIT' THEN clock_timestamp()+$10::integer*interval '1 millisecond' ELSE available_at END,
      error_code=$9, error_message=NULL
      WHERE id=$1 AND organization_id=$2 AND company_id=$3 AND status='RUNNING'
        AND lease_id=$4 AND lease_generation=$5::bigint AND attempt_count=$6
        AND lease_expires_at>clock_timestamp() AND requested_by_user_id=$7`,
    [job.id, job.organizationId, job.companyId, lease.id, lease.generation.toString(), lease.attempt, job.requestedByUserId, status, failure, delay]);
    invariant(r.rowCount === 1, "STALE_OR_EXPIRED_LEASE");
  }
  async exhaust(job: Job) {
    this.context(job);
    const r = await this.query(`UPDATE public.financial_sync_jobs SET
      status='FAILED', lease_id=NULL, lease_expires_at=NULL, finished_at=clock_timestamp(),
      error_code='ATTEMPTS_EXHAUSTED', error_message=NULL, updated_at=clock_timestamp()
      WHERE id=$1 AND attempt_count>=max_attempts AND lease_generation=$2::bigint
        AND ((status IN ('QUEUED','RETRY_WAIT') AND available_at<=clock_timestamp())
          OR (status='RUNNING' AND lease_expires_at<=clock_timestamp()))`,
    [job.id, job.leaseGeneration.toString()]);
    invariant(r.rowCount === 1, "CLAIM_CONFLICT");
  }
  async resume(job: Job) {
    this.context(job);
    const r = await this.query(`UPDATE public.financial_sync_jobs SET
      status='QUEUED', available_at=clock_timestamp(), error_code=NULL, error_message=NULL,
      updated_at=clock_timestamp()
      WHERE id=$1 AND status='RECONNECT_REQUIRED' AND attempt_count<max_attempts
        AND lease_generation=$2::bigint AND attempt_count=$3`,
    [job.id, job.leaseGeneration.toString(), job.attemptCount]);
    invariant(r.rowCount === 1, "INVALID_RESUME");
  }
  async writeBundle(job: Job, lease: Lease, bundle: Statement[]) {
    this.context(job);
    const runId = randomUUID();
    await this.query(`INSERT INTO public.sync_runs
      (id,company_id,integration_id,sync_type,initiated_by_user_id,status)
      VALUES ($1,$2,$3,'QBO_FINANCIAL_STATEMENTS',$4,'running')`,
    [runId, job.companyId, job.integrationId, job.requestedByUserId]);
    for (const s of bundle) {
      const snapshotId = randomUUID();
      await this.query(`INSERT INTO public.financial_statement_snapshots
        (id,organization_id,company_id,integration_id,source_identity,job_id,job_attempt,lease_id,
         lease_generation,sync_run_id,statement_type,requested_month,period_kind,period_month,
         period_start,period_end,accounting_basis,currency,fiscal_year_start_month,source_generated_at,
         captured_at,parser_version,quality_status,no_report_data,source_report,expected_line_count)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::bigint,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,'RECONCILED',false,$23::jsonb,$24)`,
      [snapshotId, job.organizationId, job.companyId, job.integrationId, job.sourceIdentity, job.id, lease.attempt, lease.id,
        lease.generation.toString(), runId, job.statementType, job.reportingMonth, s.periodKind, s.periodMonth, s.periodStart,
        s.periodEnd, job.accountingBasis, s.currency, s.fiscalYearStartMonth, s.sourceGeneratedAt, s.capturedAt,
        s.parserVersion, JSON.stringify(s.sourceReport), s.lines.length]);
      for (let offset = 0; offset < s.lines.length; offset += 500) {
        const rows = s.lines.slice(offset, offset + 500).map((l, n) => ({
          ordinal: offset + n, line_key: l.lineKey, source_path: l.sourcePath, row_kind: l.rowKind,
          qbo_account_id: l.qboAccountId, source_name: l.sourceName, section_code: l.sectionCode,
          control_key: l.controlKey, reported_amount: l.reportedAmount, calculated_amount: l.calculatedAmount,
        }));
        await this.query(`INSERT INTO public.financial_statement_lines
          (snapshot_id,organization_id,company_id,integration_id,statement_type,line_ordinal,snapshot_expected_line_count,
           line_key,source_path,row_kind,qbo_account_id,source_name,section_code,control_key,reported_amount,calculated_amount)
          SELECT $1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::public.statement_report_type,r.ordinal,$6::integer,
            r.line_key,r.source_path,r.row_kind,r.qbo_account_id,r.source_name,r.section_code,r.control_key,
            r.reported_amount::numeric,r.calculated_amount::numeric
          FROM jsonb_to_recordset($7::jsonb) AS r(ordinal integer,line_key text,source_path text,row_kind text,
            qbo_account_id text,source_name text,section_code text,control_key text,reported_amount text,calculated_amount text)`,
        [snapshotId, job.organizationId, job.companyId, job.integrationId, job.statementType, s.lines.length, JSON.stringify(rows)]);
      }
    }
    await this.query(`UPDATE public.sync_runs SET status='succeeded',finished_at=clock_timestamp(),records_retrieved=$2
      WHERE id=$1 AND company_id=$3 AND integration_id=$4`,
    [runId, bundle.reduce((n, s) => n + s.lines.length, 0), job.companyId, job.integrationId]);
  }
  async assertComplete(job: Job, lease: Lease, bundle: Statement[]) {
    this.context(job);
    await this.query("SET CONSTRAINTS fin_snapshot_seal IMMEDIATE");
    // Only this transaction/attempt/token's snapshots count. Previous attempts,
    // partial historical evidence and other tenants cannot satisfy success.
    const r = await this.query(`SELECT period_kind,period_month::text AS period_month,
      period_start::text AS period_start,period_end::text AS period_end,currency,
      fiscal_year_start_month,quality_status,accounting_basis,
      expected_line_count,(SELECT count(*)::integer FROM public.financial_statement_lines l
        WHERE l.snapshot_id=s.id) AS actual_count
      FROM public.financial_statement_snapshots s
      WHERE job_id=$1 AND job_attempt=$2 AND lease_id=$3 AND lease_generation=$4::bigint
        AND organization_id=$5 AND company_id=$6 AND integration_id=$7 AND source_identity=$8
        AND ingest_xid=pg_current_xact_id()`,
    [job.id, lease.attempt, lease.id, lease.generation.toString(), job.organizationId, job.companyId, job.integrationId, job.sourceIdentity]);
    const expected = expectedPeriods(job, bundle[0]!.fiscalYearStartMonth);
    invariant(r.rows.length === expected.length && expected.every(p => r.rows.filter(s =>
      s.period_kind === p.kind && s.period_month === p.month && s.period_start === p.start && s.period_end === p.end &&
      s.currency === bundle[0]!.currency && s.fiscal_year_start_month === bundle[0]!.fiscalYearStartMonth &&
      s.quality_status === "RECONCILED" && s.accounting_basis === job.accountingBasis &&
      s.expected_line_count === s.actual_count && s.actual_count > 0).length === 1), "INCOMPLETE_STORED_BUNDLE");
    this.complete = true;
  }
}
