import { randomUUID } from "node:crypto";

export const workerPolicy = Object.freeze({
  leaseMs: 120_000,
  transactionMs: 5_000,
  publicationReserveMs: 7_000,
  maxAttempts: 10,
  maxLines: 100_100,
});
export type Status = "QUEUED" | "RUNNING" | "RETRY_WAIT" | "RECONNECT_REQUIRED" | "SUCCEEDED" | "FAILED" | "CANCELLED";
export type Basis = "Cash" | "Accrual";
export type StatementType = "PROFIT_AND_LOSS" | "BALANCE_SHEET";
export type Lease = { id: string; generation: bigint; attempt: number };
export type Job = {
  id: string; organizationId: string; companyId: string; integrationId: string;
  requestedByUserId: string; sourceIdentity: string; statementType: StatementType;
  reportingMonth: string; requestedBasis: Basis | null; accountingBasis: Basis | null;
  status: Status; attemptCount: number; maxAttempts: number; availableAt: number;
  leaseId: string | null; leaseGeneration: bigint; leaseExpiresAt: number | null;
};
export type Failure = "RETRYABLE" | "RECONNECT_REQUIRED" | "RECONCILIATION_FAILED" | "INVALID_BUNDLE" | "CANCELLED";
export class WorkerError extends Error {
  constructor(readonly code: string) { super(code); this.name = "WorkerError"; }
}
export function invariant(value: unknown, code: string): asserts value {
  if (!value) throw new WorkerError(code);
}
export function assertLease(job: Job, lease: Lease, now: number, reserve = 0) {
  invariant(job.status === "RUNNING" && job.leaseId === lease.id &&
    job.leaseGeneration === lease.generation && job.attemptCount === lease.attempt &&
    job.leaseExpiresAt !== null && job.leaseExpiresAt - now > reserve, "STALE_OR_EXPIRED_LEASE");
}
export function claimPatch(job: Job, basis: Basis, now: number): { lease: Lease; expiresAt: number } | null {
  invariant(Number.isInteger(job.maxAttempts) && job.maxAttempts >= 1 &&
    job.maxAttempts <= workerPolicy.maxAttempts, "INVALID_RETRY_LIMIT");
  invariant(basis === "Cash" || basis === "Accrual", "INVALID_BASIS");
  invariant(!job.requestedBasis || job.requestedBasis === basis, "BASIS_CHANGED");
  invariant(!job.accountingBasis || job.accountingBasis === basis, "BASIS_CHANGED");
  if (job.status === "RUNNING") {
    if (job.leaseExpiresAt === null || job.leaseExpiresAt > now) return null;
  } else if (!["QUEUED", "RETRY_WAIT"].includes(job.status) || job.availableAt > now) return null;
  invariant(job.attemptCount < job.maxAttempts, "ATTEMPTS_EXHAUSTED");
  invariant(job.leaseGeneration < 9223372036854775807n, "GENERATION_EXHAUSTED");
  return { lease: { id: randomUUID(), generation: job.leaseGeneration + 1n, attempt: job.attemptCount + 1 },
    expiresAt: now + workerPolicy.leaseMs };
}
export function failureStatus(job: Job, failure: Failure): Status {
  if (failure === "CANCELLED") return "CANCELLED";
  if (job.attemptCount >= job.maxAttempts) return "FAILED";
  if (failure === "RETRYABLE") return "RETRY_WAIT";
  if (failure === "RECONNECT_REQUIRED") return "RECONNECT_REQUIRED";
  return "FAILED";
}
export function retryDelay(attempt: number) {
  return Math.min(300_000, 1_000 * 2 ** Math.min(attempt - 1, 9));
}
