import "server-only";
import { asc, eq } from "drizzle-orm";
import { db, integrationsTable } from "@workspace/db";
import { requireCompany, type Tenant } from "./access";

// Safe provider-neutral metadata only. Other providers are declared types,
// not working connections or ingestion implementations.
export async function listCompanyIntegrations(tenant: Tenant, companyId: string) {
  await requireCompany(tenant, companyId);
  return db.select({
    id: integrationsTable.id, companyId: integrationsTable.companyId,
    provider: integrationsTable.provider, name: integrationsTable.name,
    createdAt: integrationsTable.createdAt, updatedAt: integrationsTable.updatedAt,
  }).from(integrationsTable).where(eq(integrationsTable.companyId, companyId))
    .orderBy(asc(integrationsTable.createdAt), asc(integrationsTable.id));
}