import "server-only";
import { auth } from "@clerk/nextjs/server";
import type { PgPool as Pool } from "@workspace/db";
import { FinancialWorker } from "./service";
import { PostgresWorkerStore } from "./postgres-store";
import { invariant, type Basis, type Failure, type Lease } from "./policy";
import type { Statement } from "./bundle";

// Deliberately not instantiated, routed, scheduled or exported by app services.
// A future reviewed endpoint must use this boundary, never a body-supplied actor.
export function financialWorkerCommands(pool: Pool) {
  const worker = new FinancialWorker(new PostgresWorkerStore(pool));
  async function actor() {
    const { userId } = await auth(); // verified Clerk session, not a submitted ID
    invariant(userId, "AUTHENTICATION_REQUIRED");
    return userId;
  }
  return {
    claim: async (jobId: string, basis: Basis) => worker.claim(await actor(), jobId, basis),
    publish: async (jobId: string, lease: Lease, bundle: Statement[]) => worker.publish(await actor(), jobId, lease, bundle),
    fail: async (jobId: string, lease: Lease, failure: Failure) => worker.fail(await actor(), jobId, lease, failure),
    resume: async (jobId: string) => worker.resume(await actor(), jobId),
    outcome: async (jobId: string) => worker.outcome(await actor(), jobId),
  };
}
