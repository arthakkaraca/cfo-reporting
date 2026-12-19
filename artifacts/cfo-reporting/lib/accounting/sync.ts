import "server-only";
import { createHash } from "node:crypto";
import { and, eq, ne, sql } from "drizzle-orm";
import { db, accountsTable, accountSourceEventsTable, qboConnectionsTable, syncRunsTable } from "@workspace/db";
import { AccessError, requireCompany, requireConnectionManager, type Tenant } from "../access";
import { getValidAccessToken } from "../qbo/token-store";
import { QboRefreshRevokedError } from "../qbo/oauth";
import { AccountingError } from "./errors";
import { retrieveAllAccounts, validateAccountHierarchy } from "./qbo-accounts";
import { safeSyncRun } from "./service";

export async function syncChartOfAccounts(tenant: Tenant, companyId: string) {
  requireConnectionManager(tenant);
  await requireCompany(tenant, companyId);
  const [identity] = await db.select({ integrationId: qboConnectionsTable.integrationId, realmId: qboConnectionsTable.realmId, status: qboConnectionsTable.status })
    .from(qboConnectionsTable).where(eq(qboConnectionsTable.companyId, companyId));
  if (!identity || identity.status !== "connected") throw new AccountingError(409, "qbo_not_connected", "Connect or reconnect QuickBooks before synchronizing accounts.");
  const [run] = await db.insert(syncRunsTable).values({
    companyId, integrationId: identity.integrationId, syncType: "QBO_CHART_OF_ACCOUNTS", initiatedByUserId: tenant.userId,
  }).returning();
  if (!run) throw new Error("Sync tracking could not be created.");
  let retrieved = 0;
  try {
    return await db.transaction(async (tx) => {
      const locked = await tx.execute<{ acquired: boolean }>(sql`select pg_try_advisory_xact_lock(hashtextextended(${"chart-of-accounts:" + companyId}, 0)) as acquired`);
      if (!locked.rows[0]?.acquired) throw new AccountingError(409, "sync_in_progress", "An account sync is already running for this Company.");
      const now = new Date();
      // Holding the sync lock means no earlier same-company run is active.
      await tx.update(syncRunsTable).set({ status: "failed", finishedAt: now, errorCode: "interrupted", errorMessage: "The previous sync was interrupted. Retry synchronization." })
        .where(and(eq(syncRunsTable.companyId, companyId), eq(syncRunsTable.syncType, "QBO_CHART_OF_ACCOUNTS"), eq(syncRunsTable.status, "running"), ne(syncRunsTable.id, run.id)));
      const incoming = await retrieveAllAccounts(identity.realmId, (rejected) => getValidAccessToken(tenant, companyId, rejected), (count) => { retrieved = count; });
      const before = await tx.select().from(accountsTable).where(eq(accountsTable.companyId, companyId));
      const prior = new Map(before.map((a) => [a.qboAccountId, a]));
      const graph = new Map(before.map((a) => [a.qboAccountId, { qboAccountId: a.qboAccountId, parentQboAccountId: a.parentQboAccountId }]));
      for (const source of incoming) graph.set(source.qboAccountId, source);
      validateAccountHierarchy(graph.values());
      const counts = { recordsRetrieved: incoming.length, recordsCreated: 0, recordsUpdated: 0, recordsDeactivated: 0 };
      const seen = new Set<string>();
      for (const source of incoming) {
        seen.add(source.qboAccountId);
        const previous = prior.get(source.qboAccountId);
        const fingerprint = createHash("sha256").update(JSON.stringify(source)).digest("hex");
        const changed = !previous || previous.sourceFingerprint !== fingerprint || !previous.sourcePresent;
        if (!previous) counts.recordsCreated++;
        else if (changed) counts.recordsUpdated++;
        if (previous?.active && previous.sourcePresent && !source.active) counts.recordsDeactivated++;
        const fields = {
          ...source, companyId, integrationId: identity.integrationId, sourceFingerprint: fingerprint,
          sourcePresent: true, missingSince: null, lastSeenAt: now,
        };
        const [saved] = await tx.insert(accountsTable).values(fields).onConflictDoUpdate({
          target: [accountsTable.companyId, accountsTable.qboAccountId],
          set: { ...fields, updatedAt: changed ? now : previous!.updatedAt },
        }).returning({ id: accountsTable.id });
        if (!saved) throw new Error("Account persistence failed.");
        if (changed) await tx.insert(accountSourceEventsTable).values({
          companyId, accountId: saved.id, syncRunId: run.id, eventType: previous ? "updated" : "created",
          sourceSnapshot: { ...source, sourcePresent: true },
        });
      }
      const persisted = await tx.select({ id: accountsTable.id, qboAccountId: accountsTable.qboAccountId }).from(accountsTable).where(eq(accountsTable.companyId, companyId));
      const ids = new Map(persisted.map((a) => [a.qboAccountId, a.id]));
      for (const source of incoming) {
        await tx.update(accountsTable).set({ parentAccountId: source.parentQboAccountId ? ids.get(source.parentQboAccountId) ?? null : null })
          .where(and(eq(accountsTable.companyId, companyId), eq(accountsTable.qboAccountId, source.qboAccountId)));
      }
      for (const previous of before) {
        if (seen.has(previous.qboAccountId) || !previous.sourcePresent) continue;
        if (previous.active) counts.recordsDeactivated++;
        await tx.update(accountsTable).set({ sourcePresent: false, missingSince: now, updatedAt: now }).where(eq(accountsTable.id, previous.id));
        await tx.insert(accountSourceEventsTable).values({
          companyId, accountId: previous.id, syncRunId: run.id, eventType: "missing",
          sourceSnapshot: { ...previous, sourcePresent: false, missingSince: now },
        });
      }
      const [finished] = await tx.update(syncRunsTable).set({ ...counts, status: "succeeded", finishedAt: new Date() }).where(eq(syncRunsTable.id, run.id)).returning();
      // last_successful_sync_at on QBOConnection denotes financial transaction
      // sync. It is deliberately NOT changed by Chart of Accounts ingestion.
      return safeSyncRun(finished!);
    });
  } catch (error) {
    const safe = error instanceof AccountingError ? error :
      error instanceof QboRefreshRevokedError ? new AccountingError(409, "qbo_reconnect_required", "QuickBooks authorization expired. Reconnect this Company.") :
      error instanceof AccessError ? new AccountingError(409, "qbo_not_connected", "The QuickBooks connection is unavailable.") :
      new AccountingError(502, "sync_failed", "Account synchronization failed. Existing accounts and mappings were preserved.");
    await db.update(syncRunsTable).set({
      status: "failed", finishedAt: new Date(), recordsRetrieved: retrieved, errorCode: safe.code, errorMessage: safe.message,
    }).where(eq(syncRunsTable.id, run.id));
    throw safe;
  }
}