import assert from "node:assert/strict";
import { test } from "node:test";
import type { PgPool as Pool, PgPoolClient as PoolClient } from "@workspace/db";
import { FinancialWorker, type WorkerStore, type WorkerTransaction } from "./service";
import { expectedPeriods, type Statement } from "./bundle";
import { assertLease, failureStatus, type Job, type Lease, type Failure, type Status, WorkerError } from "./policy";
import { CommitOutcomeUnknown, PostgresWorkerStore } from "./postgres-store";

const id = "10000000-0000-4000-8000-000000000001";
function job(patch: Partial<Job> = {}): Job {
  return { id, organizationId: "10000000-0000-4000-8000-000000000002",
    companyId: "10000000-0000-4000-8000-000000000003", integrationId: "10000000-0000-4000-8000-000000000004",
    requestedByUserId: "10000000-0000-4000-8000-000000000005", sourceIdentity: "a".repeat(64),
    statementType: "PROFIT_AND_LOSS", reportingMonth: "2026-09-01", requestedBasis: null,
    accountingBasis: null, status: "QUEUED", attemptCount: 0, maxAttempts: 3, availableAt: 0,
    leaseId: null, leaseGeneration: 0n, leaseExpiresAt: null, ...patch };
}
function bundle(j: Job): Statement[] {
  return expectedPeriods(j, 4).map(p => ({
    periodKind: p.kind as Statement["periodKind"], periodMonth: p.month,
    periodStart: p.start, periodEnd: p.end, accountingBasis: "Accrual", currency: "USD",
    fiscalYearStartMonth: 4, sourceGeneratedAt: "2026-10-01T00:00:00Z", capturedAt: "2026-10-01T00:01:00Z",
    parserVersion: "synthetic-1", qualityStatus: "RECONCILED", noReportData: false,
    sourceReport: { Header: { ReportName: j.statementType === "PROFIT_AND_LOSS" ? "ProfitAndLoss" : "BalanceSheet",
      ReportBasis: "Accrual", Currency: "USD", StartPeriod: p.start, EndPeriod: p.end, Time: "2026-10-01T00:00:00Z" } },
    lines: j.statementType === "PROFIT_AND_LOSS" ? [
      { lineKey: "account", sourcePath: "Rows/0", rowKind: "ACCOUNT", qboAccountId: "1", sourceName: "Income",
        sectionCode: "Income", controlKey: null, reportedAmount: "100.12345678", calculatedAmount: null },
      { lineKey: "control", sourcePath: "Rows/1", rowKind: "CONTROL", qboAccountId: null, sourceName: "Net Income",
        sectionCode: null, controlKey: "PL_NET_INCOME", reportedAmount: "100.12345678", calculatedAmount: "100.12345678" },
    ] : [
      { lineKey: "assets", sourcePath: "Rows/0", rowKind: "ACCOUNT", qboAccountId: "1", sourceName: "Assets",
        sectionCode: "Assets", controlKey: null, reportedAmount: "100", calculatedAmount: null },
      { lineKey: "equity", sourcePath: "Rows/1", rowKind: "SYSTEM", qboAccountId: null, sourceName: "Native equity",
        sectionCode: "Equity", controlKey: null, reportedAmount: "100", calculatedAmount: null },
      ...["BS_TOTAL_ASSETS", "BS_LIABILITIES_EQUITY"].map((key, n) => ({
        lineKey: key, sourcePath: `Rows/${n + 2}`, rowKind: "CONTROL" as const, qboAccountId: null, sourceName: key,
        sectionCode: null, controlKey: key, reportedAmount: "100", calculatedAmount: "100",
      })),
    ],
  }));
}

// Explicit MODEL, not a PostgreSQL emulator. Tests state/lease/rollback policy.
// SQL adapter contract tests below inspect emitted SQL; real PG tests are gated.
class ModelStore implements WorkerStore {
  current = job();
  nowMs = 10_000;
  role = "OWNER";
  sourceMatches = true;
  organizationMatches = true;
  busy = false;
  history: Statement[] = [{ legacy: true } as unknown as Statement];
  interruptAt: "line" | "seal" | "commit" | "expire" | null = null;
  async transaction<T>(work: (tx: WorkerTransaction) => Promise<T>) {
    const alreadyBusy = this.busy;
    if (!alreadyBusy) this.busy = true;
    let local = structuredClone(this.current), history = structuredClone(this.history);
    const authorized = () => ["OWNER", "ADMIN"].includes(this.role) && this.organizationMatches && this.sourceMatches;
    const tx: WorkerTransaction = {
      lockAuthorizedJob: async (clerk, jobId) => !alreadyBusy && clerk === "verified" && jobId === local.id && authorized() ? local : null,
      now: async () => this.nowMs,
      claim: async (_job, basis, lease) => {
        local = { ...local, status: "RUNNING", accountingBasis: basis, attemptCount: lease.attempt,
          leaseGeneration: lease.generation, leaseId: lease.id, leaseExpiresAt: this.nowMs + 120_000 };
      },
      finish: async (_job, lease, status, _failure, delay) => {
        assertLease(local, lease, this.nowMs);
        local.status = status; local.leaseId = null; local.leaseExpiresAt = null;
        if (status === "RETRY_WAIT") local.availableAt = this.nowMs + delay;
      },
      exhaust: async () => { local.status = "FAILED"; local.leaseId = null; local.leaseExpiresAt = null; },
      resume: async () => { local.status = "QUEUED"; local.availableAt = this.nowMs; },
      writeBundle: async (_job, _lease, data) => {
        history.push(data[0]!);
        if (this.interruptAt === "line") throw new Error("interrupted line insert");
        history.push(...data.slice(1));
      },
      assertComplete: async () => {
        if (this.interruptAt === "seal") throw new WorkerError("INCOMPLETE_STORED_BUNDLE");
        if (this.interruptAt === "expire") this.nowMs = local.leaseExpiresAt!;
      },
    };
    try {
      const result = await work(tx);
      if (this.interruptAt === "commit") throw new Error("interrupted before commit");
      if (!alreadyBusy) { this.current = local; this.history = history; }
      return result;
    } finally { if (!alreadyBusy) this.busy = false; }
  }
}
async function running(type: Job["statementType"] = "PROFIT_AND_LOSS") {
  const store = new ModelStore(); store.current.statementType = type;
  const worker = new FinancialWorker(store);
  const lease = (await worker.claim("verified", id, "Accrual"))!;
  assert(lease); return { store, worker, lease };
}

test("atomic model claim: two concurrent workers receive at most one fresh lease", async () => {
  const store = new ModelStore(), worker = new FinancialWorker(store);
  const result = await Promise.all([worker.claim("verified", id, "Accrual"), worker.claim("verified", id, "Accrual")]);
  assert.equal(result.filter(Boolean).length, 1);
  assert.equal(store.current.attemptCount, 1); assert.equal(store.current.leaseGeneration, 1n);
});
test("expired reclamation advances generation/attempt and invalidates stale tokens", async () => {
  const { store, worker, lease } = await running();
  assert.equal(await worker.claim("verified", id, "Accrual"), null);
  store.nowMs = store.current.leaseExpiresAt!;
  const next = (await worker.claim("verified", id, "Accrual"))!;
  assert.notEqual(next.id, lease.id); assert.equal(next.generation, lease.generation + 1n); assert.equal(next.attempt, 2);
  await assert.rejects(worker.publish("verified", id, lease, bundle(store.current)), /STALE_OR_EXPIRED_LEASE/);
  await assert.rejects(worker.fail("verified", id, lease, "RETRYABLE"), /STALE_OR_EXPIRED_LEASE/);
});
test("expired leases cannot publish or mutate failure state before reclamation", async () => {
  const { store, worker, lease } = await running(); store.nowMs = store.current.leaseExpiresAt!;
  await assert.rejects(worker.publish("verified", id, lease, bundle(store.current)), /STALE_OR_EXPIRED_LEASE/);
  await assert.rejects(worker.fail("verified", id, lease, "RETRYABLE"), /STALE_OR_EXPIRED_LEASE/);
  assert.equal(store.history.length, 1);
});
test("wrong attempt/generation/token cannot publish", async () => {
  const { store, worker, lease } = await running();
  for (const wrong of [{ ...lease, id: "wrong" }, { ...lease, generation: 99n }, { ...lease, attempt: 9 }]) {
    await assert.rejects(worker.publish("verified", id, wrong, bundle(store.current)), /STALE_OR_EXPIRED_LEASE/);
  }
});
test("current OWNER/ADMIN accepted; MEMBER, revoked, foreign/source-changed/forged actors denied", async () => {
  for (const role of ["OWNER", "ADMIN"]) {
    const { store, worker, lease } = await running(); store.role = role;
    await worker.publish("verified", id, lease, bundle(store.current)); assert.equal(store.current.status, "SUCCEEDED");
  }
  for (const deny of ["MEMBER", "revoked", "source", "organization", "clerk"]) {
    const { store, worker, lease } = await running();
    if (deny === "MEMBER" || deny === "revoked") store.role = deny;
    if (deny === "source") store.sourceMatches = false;
    if (deny === "organization") store.organizationMatches = false;
    await assert.rejects(worker.publish(deny === "clerk" ? "body-supplied-id" : "verified", id, lease, bundle(store.current)), /WORKER_BUSY/);
    assert.equal(store.history.length, 1);
  }
});
test("retry backoff, fresh claim and terminal attempt limits", async () => {
  const { store, worker, lease } = await running(); store.current.maxAttempts = 2;
  await worker.fail("verified", id, lease, "RETRYABLE");
  assert.equal(store.current.status, "RETRY_WAIT");
  assert.equal(await worker.claim("verified", id, "Accrual"), null);
  store.nowMs += 1000;
  const next = (await worker.claim("verified", id, "Accrual"))!;
  assert.equal(next.attempt, 2); assert.notEqual(next.id, lease.id);
  await worker.fail("verified", id, next, "RETRYABLE");
  assert.equal(store.current.status, "FAILED");
  assert.equal(await worker.claim("verified", id, "Accrual"), null);
});
test("expired exhausted job is failed without allocating another attempt", async () => {
  const { store, worker } = await running(); store.current.maxAttempts = 1;
  store.nowMs = store.current.leaseExpiresAt!;
  assert.equal(await worker.claim("verified", id, "Accrual"), null);
  assert.equal(store.current.status, "FAILED"); assert.equal(store.current.attemptCount, 1);
});
test("reconnect resumes with current authority, no budget reset, no basis change", async () => {
  const { store, worker, lease } = await running();
  await worker.fail("verified", id, lease, "RECONNECT_REQUIRED");
  assert.equal(await worker.claim("verified", id, "Accrual"), null);
  await worker.resume("verified", id);
  await assert.rejects(worker.claim("verified", id, "Cash"), /BASIS_CHANGED/);
  const next = (await worker.claim("verified", id, "Accrual"))!;
  assert.equal(next.attempt, 2); assert.equal(next.generation, 2n);
  await worker.fail("verified", id, next, "CANCELLED");
  assert.equal(store.current.status, "CANCELLED");
  await assert.rejects(worker.resume("verified", id), /INVALID_RESUME/);
});
test("complete P&L and BS bundles publish atomically and preserve older history", async () => {
  for (const type of ["PROFIT_AND_LOSS", "BALANCE_SHEET"] as const) {
    const { store, worker, lease } = await running(type);
    await worker.publish("verified", id, lease, bundle(store.current));
    assert.equal(store.current.status, "SUCCEEDED");
    assert.equal(store.history.length, type === "PROFIT_AND_LOSS" ? 5 : 2);
    assert.equal(await worker.claim("verified", id, "Accrual"), null);
    await assert.rejects(worker.publish("verified", id, lease, bundle(store.current)), /STALE_OR_EXPIRED_LEASE/);
  }
});
test("missing, duplicate, mixed-currency/basis and incorrect fiscal periods rejected", async () => {
  for (const change of [
    (b: Statement[]) => b.pop(),
    (b: Statement[]) => { b[1] = structuredClone(b[0]!); },
    (b: Statement[]) => { b[1]!.currency = "EUR"; },
    (b: Statement[]) => { b[1]!.accountingBasis = "Cash"; },
    (b: Statement[]) => { b[3]!.periodStart = "2026-01-01"; },
    (b: Statement[]) => { (b[0]!.sourceReport.Header as Record<string, unknown>).Currency = "EUR"; },
  ]) {
    const { store, worker, lease } = await running(); const data = bundle(store.current); change(data);
    await assert.rejects(worker.publish("verified", id, lease, data)); assert.equal(store.history.length, 1);
  }
});
test("unsupported, unreconciled, no-activity and forged reconciliation flags never succeed", async () => {
  for (const quality of ["UNSUPPORTED", "UNRECONCILED", "NO_ACTIVITY", "forged"]) {
    const { store, worker, lease } = await running(); const data = bundle(store.current); data[0]!.qualityStatus = quality;
    await assert.rejects(worker.publish("verified", id, lease, data), /RECONCILIATION_REQUIRED/);
  }
  const { store, worker, lease } = await running(); const data = bundle(store.current);
  data[0]!.lines[1]!.reportedAmount = "99"; // labelled RECONCILED is insufficient
  await assert.rejects(worker.publish("verified", id, lease, data), /RECONCILIATION_REQUIRED/);
  await worker.fail("verified", id, lease, "RECONCILIATION_FAILED");
  assert.equal(store.current.status, "FAILED"); assert.equal(store.history.length, 1);
});
test("exact decimal and Balance Sheet equation failures rejected without rounding", async () => {
  for (const value of ["NaN", "Infinity", "1.000000001", "1e2", "10000000000000000"]) {
    const { store, worker, lease } = await running(); const data = bundle(store.current); data[0]!.lines[0]!.reportedAmount = value;
    await assert.rejects(worker.publish("verified", id, lease, data), /INVALID_DECIMAL/);
  }
  const { store, worker, lease } = await running("BALANCE_SHEET"); const data = bundle(store.current);
  data[0]!.lines[1]!.reportedAmount = "99";
  await assert.rejects(worker.publish("verified", id, lease, data), /RECONCILIATION_REQUIRED/);
});
test("partial writes, failed sealing, expiry during publication and interruption roll back model", async () => {
  for (const stage of ["line", "seal", "expire", "commit"] as const) {
    const { store, worker, lease } = await running(); store.interruptAt = stage;
    await assert.rejects(worker.publish("verified", id, lease, bundle(store.current)));
    assert.equal(store.current.status, "RUNNING"); assert.equal(store.history.length, 1);
  }
});
test("insufficient publication reserve rejects before inserting anything", async () => {
  const { store, worker, lease } = await running(); store.nowMs = store.current.leaseExpiresAt! - 7000;
  await assert.rejects(worker.publish("verified", id, lease, bundle(store.current)), /STALE_OR_EXPIRED_LEASE/);
  assert.equal(store.history.length, 1);
});
test("terminal/retry status matrix never converts reconciliation failure to success", () => {
  for (const failure of ["RETRYABLE", "RECONNECT_REQUIRED", "RECONCILIATION_FAILED", "INVALID_BUNDLE", "CANCELLED"] as Failure[]) {
    assert.notEqual(failureStatus(job({ attemptCount: 1 }), failure), "SUCCEEDED");
    assert.equal(failureStatus(job({ attemptCount: 3 }), failure), failure === "CANCELLED" ? "CANCELLED" : "FAILED");
  }
});

// Driver-contract recorder. No pg pool/socket, SQL execution or credentials.
class Recorder {
  calls: { sql: string; values: unknown[] }[] = [];
  releases: (boolean | undefined)[] = [];
  failAt = "";
  finishRows = 1;
  jobVisible = true;
  authorityAvailable = true;
  j = job({ status: "RUNNING", accountingBasis: "Accrual", attemptCount: 1, leaseId: id,
    leaseGeneration: 1n, leaseExpiresAt: 1_000_000 });
  snapshots: Record<string, unknown>[] = [];
  async query(sql: string, values: unknown[] = []) {
    this.calls.push({ sql, values });
    if (this.failAt && sql.includes(this.failAt)) throw new Error("injected driver interruption");
    if (sql.includes("SELECT j.*") && !this.jobVisible) return { rows: [], rowCount: 0 };
    if (sql.includes("SELECT u.id, q.realm_id") && !this.authorityAvailable) return { rows: [], rowCount: 0 };
    if (sql.includes("SELECT j.*")) return { rows: [{
      id: this.j.id, organization_id: this.j.organizationId, company_id: this.j.companyId, integration_id: this.j.integrationId,
      requested_by_user_id: this.j.requestedByUserId, source_identity: this.j.sourceIdentity, statement_type: this.j.statementType,
      month_text: this.j.reportingMonth, requested_basis: null, accounting_basis: this.j.accountingBasis, status: this.j.status,
      attempt_count: this.j.attemptCount, max_attempts: this.j.maxAttempts, generation_text: this.j.leaseGeneration.toString(),
      lease_id: this.j.leaseId, expires_ms: this.j.leaseExpiresAt, available_ms: 0,
    }], rowCount: 1 };
    if (sql.includes("SELECT u.id, q.realm_id")) return { rows: [{ id: this.j.requestedByUserId, realm_id: "synthetic-realm" }], rowCount: 1 };
    if (sql.includes("AS realm_lock")) return { rows: [{ realm_lock: true, company_lock: true }], rowCount: 1 };
    if (sql.startsWith("SELECT extract(epoch")) return { rows: [{ now: 10_000 }], rowCount: 1 };
    if (sql.includes("SELECT period_kind")) return { rows: this.snapshots, rowCount: this.snapshots.length };
    if (sql.includes("RETURNING lease_generation")) return { rows: [{ lease_generation: (this.j.leaseGeneration + 1n).toString(), attempt_count: this.j.attemptCount + 1 }], rowCount: 1 };
    if (sql.startsWith("UPDATE public.financial_sync_jobs SET")) return { rows: [], rowCount: this.finishRows };
    return { rows: [], rowCount: 1 };
  }
  release(destroy?: boolean) { this.releases.push(destroy); }
  pool() { return { connect: async () => this as unknown as PoolClient } as Pick<Pool, "connect">; }
}
function readyRecorder() {
  const r = new Recorder(), data = bundle(r.j);
  r.snapshots = data.map(s => ({
    period_kind: s.periodKind, period_month: s.periodMonth, period_start: s.periodStart, period_end: s.periodEnd,
    currency: s.currency, fiscal_year_start_month: 4, quality_status: "RECONCILED", accounting_basis: "Accrual",
    expected_line_count: s.lines.length, actual_count: s.lines.length,
  }));
  return { r, data, worker: new FinancialWorker(new PostgresWorkerStore(r.pool())), lease: { id, generation: 1n, attempt: 1 } };
}
test("PG adapter contract: bound scoped auth, row/advisory locks and atomic claim SQL", async () => {
  const r = new Recorder(); r.j.status = "QUEUED"; r.j.attemptCount = 0; r.j.leaseGeneration = 0n; r.j.accountingBasis = null;
  const lease = await new FinancialWorker(new PostgresWorkerStore(r.pool())).claim("verified", id, "Accrual");
  assert.equal(lease!.generation, 1n);
  const sql = r.calls.map(c => c.sql).join("\n");
  for (const fragment of ["FOR UPDATE OF j SKIP LOCKED", "FOR SHARE OF u,m,c,i,q", "clerk_id=$2", "m.organization_id=j.organization_id",
    "i.company_id=c.id", "q.company_id=c.id", "pg_try_advisory_xact_lock", "lease_generation=lease_generation+1",
    "attempt_count=attempt_count+1", "j.attempt_count<j.max_attempts", "NOT EXISTS", "lease_expires_at<=clock_timestamp()"]) assert(sql.includes(fragment), fragment);
  assert.equal(r.calls.at(-1)!.sql, "COMMIT");
});
test("PG adapter contract: inserts only, bounded tx settings, seal then stored check then success CAS", async () => {
  const { r, data, worker, lease } = readyRecorder();
  await worker.publish("verified", id, lease, data);
  const sql = r.calls.map(c => c.sql);
  assert(sql.includes("SET LOCAL statement_timeout = '4500ms'"));
  assert(sql.includes("SET LOCAL idle_in_transaction_session_timeout = '1000ms'"));
  const seal = sql.indexOf("SET CONSTRAINTS fin_snapshot_seal IMMEDIATE");
  const success = sql.findIndex(s => s.startsWith("UPDATE public.financial_sync_jobs SET"));
  assert(seal > 0 && success > seal);
  assert(sql[success]!.includes("lease_expires_at>clock_timestamp()"));
  assert(sql[success]!.includes("lease_id=$4 AND lease_generation=$5::bigint AND attempt_count=$6"));
  assert(sql.some(s => s.includes("ingest_xid=pg_current_xact_id()")));
  assert(!sql.some(s => /DELETE|TRUNCATE|DROP/.test(s)));
  assert.equal(sql.at(-1), "COMMIT");
});
test("PG adapter detects incomplete stored bundle independently of valid input", async () => {
  const { r, data, worker, lease } = readyRecorder(); r.snapshots.pop();
  await assert.rejects(worker.publish("verified", id, lease, data), /INCOMPLETE_STORED_BUNDLE/);
  assert.equal(r.calls.at(-1)!.sql, "ROLLBACK");
  assert(!r.calls.some(c => c.sql === "COMMIT"));
});
test("PG driver errors on line insert, seal and finish cause ROLLBACK, no COMMIT", async () => {
  for (const stage of ["INSERT INTO public.financial_statement_lines", "SET CONSTRAINTS", "UPDATE public.financial_sync_jobs SET"]) {
    const { r, data, worker, lease } = readyRecorder(); r.failAt = stage;
    await assert.rejects(worker.publish("verified", id, lease, data), /injected driver interruption/);
    assert.equal(r.calls.at(-1)!.sql, "ROLLBACK"); assert(!r.calls.some(c => c.sql === "COMMIT"));
    assert.deepEqual(r.releases, [undefined]);
  }
});
test("COMMIT interruption returns indeterminate outcome, never known-success or automatic retry", async () => {
  const { r, data, worker, lease } = readyRecorder(); r.failAt = "COMMIT";
  await assert.rejects(worker.publish("verified", id, lease, data), CommitOutcomeUnknown);
  assert.equal(r.calls.filter(c => c.sql === "COMMIT").length, 1);
});
test("final database CAS rejects lease expiration after the last application clock read", async () => {
  const { r, data, worker, lease } = readyRecorder(); r.finishRows = 0;
  await assert.rejects(worker.publish("verified", id, lease, data), /STALE_OR_EXPIRED_LEASE/);
  assert.equal(r.calls.at(-1)!.sql, "ROLLBACK");
});
test("bounded transaction timer destroys its connection and never returns an open tx to pool", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const r = new Recorder(), store = new PostgresWorkerStore(r.pool());
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const pending = store.transaction(async () => { enter(); await gate; });
  await entered;
  t.mock.timers.tick(5001);
  assert.deepEqual(r.releases, [true]);
  release();
  await assert.rejects(pending, /PUBLICATION_TRANSACTION_TIMEOUT/);
  assert(!r.calls.some(c => c.sql === "COMMIT"));
});
test("timeout during rollback destroys the client only once and preserves the original error", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let enter!: () => void, disconnect!: (error: Error) => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  class SlowRollback extends Recorder {
    override async query(sql: string, values: unknown[] = []) {
      if (sql === "ROLLBACK") {
        this.calls.push({ sql, values }); enter();
        return new Promise<Awaited<ReturnType<Recorder["query"]>>>((_resolve, reject) => { disconnect = reject; });
      }
      return super.query(sql, values);
    }
    override release(destroy?: boolean) {
      super.release(destroy);
      if (destroy) disconnect(new Error("connection destroyed"));
    }
  }
  const r = new SlowRollback(), store = new PostgresWorkerStore(r.pool());
  const pending = store.transaction(async () => { throw new WorkerError("ORIGINAL_BODY_ERROR"); });
  await entered; t.mock.timers.tick(5001);
  await assert.rejects(pending, /ORIGINAL_BODY_ERROR/);
  assert.deepEqual(r.releases, [true]);
});
test("outcome inspection is reauthorized and exposes no live token", async () => {
  const { store, worker, lease } = await running();
  await worker.publish("verified", id, lease, bundle(store.current));
  assert.deepEqual(await worker.outcome("verified", id), { status: "SUCCEEDED", attempt: 1, generation: "1" });
  store.role = "MEMBER";
  await assert.rejects(worker.outcome("verified", id), /WORKER_BUSY/);
});
test("foreign company/job requests and changed database authority cannot write", async () => {
  const { store, worker, lease } = await running();
  await assert.rejects(worker.publish("verified", "10000000-0000-4000-8000-000000000099", lease, bundle(store.current)), /WORKER_BUSY/);
  for (const phase of ["hidden", "changed"]) {
    const { r, data, worker: pgWorker, lease: pgLease } = readyRecorder();
    if (phase === "hidden") r.jobVisible = false; else r.authorityAvailable = false;
    await assert.rejects(pgWorker.publish("verified", id, pgLease, data));
    assert(!r.calls.some(c => c.sql.startsWith("INSERT") || c.sql.startsWith("UPDATE")));
    assert.equal(r.calls.at(-1)!.sql, "ROLLBACK");
  }
});
test("untrusted repository call cannot bypass locked authorization or bundle completion", async () => {
  const r = new Recorder(), store = new PostgresWorkerStore(r.pool());
  await assert.rejects(store.transaction(tx => tx.finish(r.j, { id, generation: 1n, attempt: 1 }, "SUCCEEDED", null, 0)), /UNAUTHORIZED_WORKER_TRANSACTION/);
  await assert.rejects(store.transaction(async tx => {
    const locked = (await tx.lockAuthorizedJob("verified", id))!;
    await tx.finish(locked, { id, generation: 1n, attempt: 1 }, "SUCCEEDED", null, 0);
  }), /INCOMPLETE_STORED_BUNDLE/);
});
