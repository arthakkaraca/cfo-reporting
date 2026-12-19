import { assertLease, claimPatch, failureStatus, invariant, retryDelay, workerPolicy, type Basis, type Failure, type Job, type Lease, type Status } from "./policy";
import { validateBundle, type Statement } from "./bundle";

// Implementations must provide an atomic transaction and lock/authorize against
// CURRENT database state. clerkId is supplied only by the server Clerk boundary.
export interface WorkerTransaction {
  lockAuthorizedJob(clerkId: string, jobId: string): Promise<Job | null>;
  now(): Promise<number>;
  claim(job: Job, basis: Basis, lease: Lease): Promise<void>;
  finish(job: Job, lease: Lease, status: Status, failure: Failure | null, delay: number): Promise<void>;
  exhaust(job: Job): Promise<void>;
  resume(job: Job): Promise<void>;
  writeBundle(job: Job, lease: Lease, bundle: Statement[]): Promise<void>;
  assertComplete(job: Job, lease: Lease, bundle: Statement[]): Promise<void>;
}
export interface WorkerStore {
  transaction<T>(work: (tx: WorkerTransaction) => Promise<T>): Promise<T>;
}
export class FinancialWorker {
  constructor(private readonly store: WorkerStore) {}
  async outcome(clerkId: string, jobId: string) {
    return this.store.transaction(async tx => {
      const job = await tx.lockAuthorizedJob(clerkId, jobId);
      invariant(job, "WORKER_BUSY");
      return { status: job.status, attempt: job.attemptCount, generation: job.leaseGeneration.toString() };
    });
  }
  async claim(clerkId: string, jobId: string, basis: Basis) {
    return this.store.transaction(async tx => {
      const job = await tx.lockAuthorizedJob(clerkId, jobId);
      if (!job) return null; // locked by another worker; no authority inferred
      const now = await tx.now();
      const eligible = (["QUEUED", "RETRY_WAIT"].includes(job.status) && job.availableAt <= now) ||
        (job.status === "RUNNING" && job.leaseExpiresAt !== null && job.leaseExpiresAt <= now);
      if (eligible && job.attemptCount >= job.maxAttempts) { await tx.exhaust(job); return null; }
      const patch = claimPatch(job, basis, now);
      if (!patch) return null;
      await tx.claim(job, basis, patch.lease);
      return patch.lease;
    });
  }
  async fail(clerkId: string, jobId: string, lease: Lease, failure: Failure) {
    invariant(["RETRYABLE", "RECONNECT_REQUIRED", "RECONCILIATION_FAILED", "INVALID_BUNDLE", "CANCELLED"].includes(failure), "INVALID_FAILURE");
    return this.store.transaction(async tx => {
      const job = await tx.lockAuthorizedJob(clerkId, jobId);
      invariant(job, "WORKER_BUSY");
      assertLease(job, lease, await tx.now());
      await tx.finish(job, lease, failureStatus(job, failure), failure, retryDelay(job.attemptCount));
    });
  }
  async resume(clerkId: string, jobId: string) {
    return this.store.transaction(async tx => {
      const job = await tx.lockAuthorizedJob(clerkId, jobId);
      invariant(job && job.status === "RECONNECT_REQUIRED" && job.attemptCount < job.maxAttempts, "INVALID_RESUME");
      await tx.resume(job);
    });
  }
  async publish(clerkId: string, jobId: string, lease: Lease, input: Statement[]) {
    // Snapshot the caller's object before any await; no TOCTOU mutation of data
    // between validation and insertion. No network or provider work in this tx.
    const bundle = structuredClone(input);
    invariant(Array.isArray(bundle) && [1, 4].includes(bundle.length), "INCOMPLETE_BUNDLE");
    const anchor = bundle.find(s => s.periodKind === "FISCAL_YTD" || s.periodKind === "AS_OF");
    invariant(anchor, "INCOMPLETE_BUNDLE");
    const frame = { reportingMonth: anchor.periodMonth,
      statementType: bundle.length === 4 ? "PROFIT_AND_LOSS" as const : "BALANCE_SHEET" as const,
      accountingBasis: anchor.accountingBasis };
    // Potentially large validation/decimal work is outside the bounded SQL tx.
    validateBundle(frame, bundle);
    return this.store.transaction(async tx => {
      const job = await tx.lockAuthorizedJob(clerkId, jobId);
      invariant(job, "WORKER_BUSY");
      assertLease(job, lease, await tx.now(), workerPolicy.publicationReserveMs);
      invariant(job.reportingMonth === frame.reportingMonth && job.statementType === frame.statementType &&
        job.accountingBasis === frame.accountingBasis, "BUNDLE_SCOPE_CHANGED");
      await tx.writeBundle(job, lease, bundle);
      // Includes SET CONSTRAINTS and an independent stored bundle check.
      await tx.assertComplete(job, lease, bundle);
      assertLease(job, lease, await tx.now());
      await tx.finish(job, lease, "SUCCEEDED", null, 0);
      // COMMIT is owned by the bounded store transaction. Do not auto-retry an
      // ambiguous COMMIT: first inspect durable job outcome with fresh auth.
    });
  }
}
