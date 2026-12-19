import "server-only";
import { and, eq } from "drizzle-orm";
import { db, companiesTable, integrationsTable } from "@workspace/db";

export class AccessError extends Error {
  constructor(readonly status: 401 | 403 | 404, message: string) {
    super(message);
    this.name = "AccessError";
  }
}
export type Tenant = { userId: string; organizationId: string; organizationName: string; role: "OWNER" | "ADMIN" | "MEMBER" };

export function requireConnectionManager(tenant: Tenant) {
  if (tenant.role === "MEMBER") throw new AccessError(403, "Only firm owners and administrators can manage QuickBooks connections.");
}

export async function requireCompany(tenant: Tenant, companyId: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(companyId)) {
    throw new AccessError(404, "Company not found.");
  }
  const [company] = await db.select().from(companiesTable).where(and(eq(companiesTable.id, companyId), eq(companiesTable.organizationId, tenant.organizationId)));
  if (!company) throw new AccessError(404, "Company not found.");
  return company;
}

// Resolve through Company to the session's firm; neither provider identity
// nor a submitted company/organization ID is sufficient authorization.
export async function requireIntegration(tenant: Tenant, integrationId: string, expectedCompanyId?: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(integrationId)) {
    throw new AccessError(404, "Integration not found.");
  }
  const [integration] = await db.select({ integration: integrationsTable }).from(integrationsTable)
    .innerJoin(companiesTable, eq(companiesTable.id, integrationsTable.companyId))
    .where(and(
      eq(integrationsTable.id, integrationId),
      eq(companiesTable.organizationId, tenant.organizationId),
      expectedCompanyId ? eq(companiesTable.id, expectedCompanyId) : undefined,
    ));
  if (!integration) throw new AccessError(404, "Integration not found.");
  return integration.integration;
}