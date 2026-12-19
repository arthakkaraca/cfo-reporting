import "server-only";
import { and, desc, eq } from "drizzle-orm";
import { db, financialReportSnapshotsTable } from "@workspace/db";
import { requireCompany, type Tenant } from "../access";
import { buildMappingActivity, validMappingSnapshot, type ActivityAccount } from "../accounting/mapping-activity";
import { connectionIdentity } from "./service";

export async function getMappingActivity(tenant: Tenant, companyId: string, accounts: ActivityAccount[]) {
  await requireCompany(tenant, companyId);
  const identity = await connectionIdentity(tenant, companyId);
  let skipped = 0;
  if (identity) {
    // Read stored snapshots only; no token refresh or provider request.
    // Page backwards so an unsupported/malformed latest payload cannot hide
    // the most recent usable snapshot. Current realm and integration must match.
    for (let offset = 0; ; offset += 20) {
      const rows = await db.select({
        month: financialReportSnapshotsTable.month, payload: financialReportSnapshotsTable.payload,
        fetchedAt: financialReportSnapshotsTable.fetchedAt,
      }).from(financialReportSnapshotsTable).where(and(
        eq(financialReportSnapshotsTable.companyId, companyId),
        eq(financialReportSnapshotsTable.organizationId, tenant.organizationId),
        eq(financialReportSnapshotsTable.integrationId, identity.integrationId),
        eq(financialReportSnapshotsTable.sourceIdentity, identity.sourceIdentity),
      )).orderBy(desc(financialReportSnapshotsTable.fetchedAt), desc(financialReportSnapshotsTable.id)).limit(20).offset(offset);
      for (const row of rows) {
        const snapshot = validMappingSnapshot(row.payload, row.month);
        if (snapshot) return buildMappingActivity(accounts, identity.integrationId,
          { snapshot, fetchedAt: row.fetchedAt.toISOString() }, skipped);
        skipped++;
      }
      if (rows.length < 20) break;
    }
  }
  return buildMappingActivity(accounts, identity?.integrationId ?? null, null, skipped);
}