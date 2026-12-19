import "server-only";
import { and, asc, desc, eq, isNotNull } from "drizzle-orm";
import { db, companiesTable, integrationsTable, syncRunsTable } from "@workspace/db";
import type { Tenant } from "./access";
import { getQboCompanyStatuses } from "./qbo/token-store";

// The Company service owns the workspace list. Providers enrich a Company;
// they do not define its identity or determine which companies exist.
export async function listCompanies(tenant: Tenant) {
  const companies = await db.select({ id: companiesTable.id, name: companiesTable.name })
    .from(companiesTable).where(eq(companiesTable.organizationId, tenant.organizationId))
    .orderBy(asc(companiesTable.createdAt), asc(companiesTable.name));
  const integrations = await db.select({
    id: integrationsTable.id, companyId: integrationsTable.companyId,
    provider: integrationsTable.provider, name: integrationsTable.name,
  }).from(integrationsTable).innerJoin(companiesTable, eq(companiesTable.id, integrationsTable.companyId))
    .where(eq(companiesTable.organizationId, tenant.organizationId)).orderBy(asc(integrationsTable.createdAt), asc(integrationsTable.id));
  const qboStatuses = await getQboCompanyStatuses(tenant);
  const accountSyncs = await db.selectDistinctOn([syncRunsTable.companyId], {
    companyId: syncRunsTable.companyId, finishedAt: syncRunsTable.finishedAt,
  }).from(syncRunsTable).innerJoin(companiesTable, eq(companiesTable.id, syncRunsTable.companyId))
    .where(and(eq(companiesTable.organizationId, tenant.organizationId), eq(syncRunsTable.status, "succeeded"),
      eq(syncRunsTable.syncType, "QBO_CHART_OF_ACCOUNTS"), isNotNull(syncRunsTable.finishedAt)))
    .orderBy(asc(syncRunsTable.companyId), desc(syncRunsTable.finishedAt));
  const lastAccountSync = new Map(accountSyncs.map(run => [run.companyId, run.finishedAt?.toISOString() ?? null]));
  return companies.map((company) => ({
    ...company,
    lastSuccessfulAccountSyncAt: lastAccountSync.get(company.id) ?? null,
    integrations: integrations.filter((integration) => integration.companyId === company.id),
    // Compatibility projection for the existing QBO-only connect controls.
    // Future provider-specific status comes from its own adapter, not a
    // misleading global "company connected" state.
    ...(qboStatuses.get(company.id) ?? {
      status: "not_connected" as const, connectedAt: null,
      lastSuccessfulSyncAt: null, refreshUnavailable: false,
    }),
  }));
}