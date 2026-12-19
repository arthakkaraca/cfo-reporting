import { AccountingError } from "../accounting/errors";
import { retrieveMonthlyBundle, type NativeReader } from "./monthly-normalizer";
import { WorkerError, type Basis, type Failure, type Lease, type StatementType } from "./worker/policy";
import type { Statement } from "./worker/bundle";

export interface MonthlyWorker {
  claim(actor: string, jobId: string, basis: Basis): Promise<Lease | null>;
  publish(actor: string, jobId: string, lease: Lease, statements: Statement[]): Promise<void>;
  fail(actor: string, jobId: string, lease: Lease, failure: Failure): Promise<void>;
}
export function classifyMonthlyFailure(error: unknown): Failure {
  if (error instanceof AccountingError) {
    if (error.code === "qbo_reconnect_required") return "RECONNECT_REQUIRED";
    if (error.code === "reconciliation_failed") return "RECONCILIATION_FAILED";
    if (error.status === 429 || error.status >= 500 && error.code !== "unsupported_financial_report" && error.code !== "account_ids_unavailable") return "RETRYABLE";
  }
  return "INVALID_BUNDLE";
}
export async function runMonthlyJob(worker: MonthlyWorker, actor: string, jobId: string, month: string,
  basis: Basis, type: StatementType, source: () => Promise<{ reader: NativeReader; fiscalStart: number }>) {
  const lease = await worker.claim(actor, jobId, basis);
  if (!lease) throw new AccountingError(409, "financial_job_busy", "This job is busy, not yet due, or has exhausted its attempts. Read its saved status before retrying.");
  try {
    const { reader, fiscalStart } = await source();
    const statements = await retrieveMonthlyBundle(reader, type, month, basis, fiscalStart);
    await worker.publish(actor, jobId, lease, statements);
  } catch (error) {
    // Never turn an indeterminate commit into FAILED or repeat publication.
    if (error instanceof WorkerError && error.code === "COMMIT_OUTCOME_UNKNOWN") throw error;
    try { await worker.fail(actor, jobId, lease, classifyMonthlyFailure(error)); }
    catch (failureError) {
      if (failureError instanceof WorkerError && failureError.code === "COMMIT_OUTCOME_UNKNOWN") throw failureError;
      // Revoked/expired workers cannot change job state; leave reclaim to policy.
    }
    throw error;
  }
}
