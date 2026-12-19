import "server-only";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { db, accountsTable, qboConnectionsTable, reportSectionsTable, reportLinesTable, syncRunsTable } from "@workspace/db";
import { requireCompany, type Tenant } from "../access";
import { ensureReportingTemplate, readReportingTemplate } from "./reporting";
import type { ChartData, SyncRunView } from "./types";
import { statementSummary, type ReportType } from "./statement-types";
import { statementStorage } from "./statement-storage";
import { getMappingActivity } from "../financial/mapping-activity-service";

export function safeSyncRun(row: typeof syncRunsTable.$inferSelect): SyncRunView {
  return {
    id: row.id, startedAt: row.startedAt.toISOString(), finishedAt: row.finishedAt?.toISOString() ?? null,
    status: row.status, recordsRetrieved: row.recordsRetrieved, recordsCreated: row.recordsCreated,
    recordsUpdated: row.recordsUpdated, recordsDeactivated: row.recordsDeactivated,
    errorCode: row.errorCode, errorMessage: row.errorMessage,
  };
}

export async function getChartData(tenant: Tenant, companyId: string, reportType: ReportType = "PROFIT_AND_LOSS", includeActivity = false): Promise<ChartData> {
  const company = await requireCompany(tenant, companyId);
  // Preserve authorized manager setup, but never initialize/upgrade on MEMBER reads.
  if (tenant.role !== "MEMBER") await ensureReportingTemplate(tenant, companyId, reportType);
  const template = await readReportingTemplate(tenant, companyId, reportType);
  const templateId = template?.id;
  const { mappings: mappingTable } = statementStorage(reportType);
  const accounts = await db.select({
    id: accountsTable.id, integrationId: accountsTable.integrationId, qboAccountId: accountsTable.qboAccountId, name: accountsTable.name,
    fullyQualifiedName: accountsTable.fullyQualifiedName, accountNumber: accountsTable.accountNumber,
    accountType: accountsTable.accountType, accountSubType: accountsTable.accountSubType,
    active: accountsTable.active, sourcePresent: accountsTable.sourcePresent, subAccount: accountsTable.subAccount,
    parentAccountId: accountsTable.parentAccountId, classification: accountsTable.classification,
    currencyCode: accountsTable.currencyCode, sourceUpdatedAt: accountsTable.sourceUpdatedAt,
    reportLineId: mappingTable.reportLineId,
  }).from(accountsTable).leftJoin(mappingTable, and(eq(accountsTable.id, mappingTable.accountId), eq(mappingTable.companyId, companyId), templateId ? eq(mappingTable.templateId, templateId) : sql`false`))
    .where(eq(accountsTable.companyId, companyId)).orderBy(asc(accountsTable.fullyQualifiedName), asc(accountsTable.name), asc(accountsTable.id));
  const sections = templateId ? await db.select({ id: reportSectionsTable.id, name: reportSectionsTable.name, position: reportSectionsTable.position })
    .from(reportSectionsTable).where(eq(reportSectionsTable.templateId, templateId)).orderBy(asc(reportSectionsTable.position), asc(reportSectionsTable.id)) : [];
  const lines = templateId ? await db.select({
    id: reportLinesTable.id, sectionId: reportLinesTable.sectionId, parentLineId: reportLinesTable.parentLineId,
    name: reportLinesTable.name, kind: reportLinesTable.kind, position: reportLinesTable.position,
  }).from(reportLinesTable).where(eq(reportLinesTable.templateId, templateId)).orderBy(asc(reportLinesTable.position), asc(reportLinesTable.id)) : [];
  const [connection] = await db.select({ status: qboConnectionsTable.status, refreshTokenExpiresAt: qboConnectionsTable.refreshTokenExpiresAt }).from(qboConnectionsTable).where(eq(qboConnectionsTable.companyId, companyId));
  const scope = and(eq(syncRunsTable.companyId, companyId), eq(syncRunsTable.syncType, "QBO_CHART_OF_ACCOUNTS"));
  const [latestRun] = await db.select().from(syncRunsTable).where(scope).orderBy(desc(syncRunsTable.startedAt), desc(syncRunsTable.id)).limit(1);
  const [latestSuccess] = await db.select({ finishedAt: syncRunsTable.finishedAt }).from(syncRunsTable).where(and(scope, eq(syncRunsTable.status, "succeeded")))
    .orderBy(desc(syncRunsTable.finishedAt)).limit(1);
  return {
    company: { id: company.id, name: company.name }, canManage: tenant.role !== "MEMBER",
    connectionStatus: !connection ? "not_connected" : connection.refreshTokenExpiresAt <= new Date() ? "reconnect_required" : connection.status,
    accounts: accounts.map(({ integrationId: _integrationId, ...a }) => ({ ...a, sourceUpdatedAt: a.sourceUpdatedAt?.toISOString() ?? null })),
    template: {
      id: template?.id ?? "", name: template?.name ?? (reportType === "PROFIT_AND_LOSS" ? "Management P&L" : "Balance Sheet"),
      reportType, initialized: !!template, shared: true, sections, lines,
    },
    summary: statementSummary(accounts, reportType),
    latestSuccessfulSyncAt: latestSuccess?.finishedAt?.toISOString() ?? null,
    latestRun: latestRun ? safeSyncRun(latestRun) : null,
    ...(includeActivity ? { activity: reportType === "PROFIT_AND_LOSS" ? await getMappingActivity(tenant, companyId, accounts) : null } : {}),
  };
}