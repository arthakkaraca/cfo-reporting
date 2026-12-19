import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { db, companiesTable, integrationsTable, qboConnectionsTable } from "@workspace/db";
import { AccessError, requireCompany, requireConnectionManager, type Tenant } from "../access";
import { decryptToken, encryptToken } from "./encryption";
import { getQboConfig } from "./config";
import { QboRefreshRevokedError, refreshTokens, type QboTokenResponse } from "./oauth";

export async function getQboCompanyStatuses(tenant: Tenant) {
  const rows = await db.select({
    id: companiesTable.id,
    status: qboConnectionsTable.status,
    connectedAt: qboConnectionsTable.connectedAt,
    lastSuccessfulSyncAt: qboConnectionsTable.lastSuccessfulSyncAt,
    accessTokenExpiresAt: qboConnectionsTable.accessTokenExpiresAt,
    refreshTokenExpiresAt: qboConnectionsTable.refreshTokenExpiresAt,
  }).from(qboConnectionsTable).innerJoin(integrationsTable, eq(integrationsTable.id, qboConnectionsTable.integrationId))
    .innerJoin(companiesTable, eq(companiesTable.id, integrationsTable.companyId))
    .where(eq(companiesTable.organizationId, tenant.organizationId));
  // Status GETs are observational for every role. An expired access token is
  // refreshable by an authorized operation, not evidence of disconnection.
  return new Map(rows.map((row) => [row.id, {
    status: !row.status ? "not_connected" as const :
      row.status === "reconnect_required" || (row.refreshTokenExpiresAt && row.refreshTokenExpiresAt <= new Date()) ? "reconnect_required" as const : "connected" as const,
    connectedAt: row.connectedAt?.toISOString() ?? null,
    lastSuccessfulSyncAt: row.lastSuccessfulSyncAt?.toISOString() ?? null,
    refreshUnavailable: false,
  }] as const));
}

export async function saveConnection(tenant: Tenant, requestedCompanyId: string | null, realmId: string,
  acquireTokens: () => Promise<{ companyName: string; tokens: QboTokenResponse }>) {
  requireConnectionManager(tenant);
  if (requestedCompanyId) await requireCompany(tenant, requestedCompanyId);
  return db.transaction(async (tx) => {
    // Serializes reconnects and first links of this realm across instances.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${realmId}, 0))`);
    const [existing] = await tx.select({ companyId: companiesTable.id, organizationId: companiesTable.organizationId })
      .from(qboConnectionsTable).innerJoin(integrationsTable, eq(integrationsTable.id, qboConnectionsTable.integrationId))
      .innerJoin(companiesTable, eq(companiesTable.id, integrationsTable.companyId))
      .where(eq(qboConnectionsTable.realmId, realmId));
    if (existing && (existing.organizationId !== tenant.organizationId || (requestedCompanyId && existing.companyId !== requestedCompanyId))) {
      throw new AccessError(403, "This QuickBooks company is already linked to another company record.");
    }
    let companyId = requestedCompanyId ?? existing?.companyId;
    if (companyId) {
      // Lock the parent even on the first link, when there is no connection
      // row yet. Different realm authorizations targeting the same local
      // company must not race into an unconditional upsert.
      const [company] = await tx.select({ id: companiesTable.id }).from(companiesTable)
        .where(and(eq(companiesTable.id, companyId), eq(companiesTable.organizationId, tenant.organizationId))).for("update");
      if (!company) throw new AccessError(404, "Company not found.");
    }
    // Acquire the provider's new pair only AFTER locking the realm and
    // existing row. Refresh uses the same lock order, so a slow company
    // lookup cannot cause a reconnect to overwrite a later rotated pair.
    const [oldConnection] = companyId ? await tx.select().from(qboConnectionsTable).where(eq(qboConnectionsTable.companyId, companyId)).for("update") : [];
    if (oldConnection && oldConnection.realmId !== realmId) {
      throw new AccessError(403, "Reconnect using the same QuickBooks company, or connect it as a new company.");
    }
    const { companyName, tokens } = await acquireTokens();
    if (!companyId) {
      const [company] = await tx.insert(companiesTable).values({ name: companyName, organizationId: tenant.organizationId }).returning({ id: companiesTable.id });
      if (!company) throw new Error("Company creation failed.");
      companyId = company.id;
    }
    const now = new Date();
    let integrationId = oldConnection?.integrationId;
    if (!integrationId) {
      const [integration] = await tx.insert(integrationsTable).values({
        companyId, provider: "QUICKBOOKS_ONLINE", name: "QuickBooks Online",
      }).returning({ id: integrationsTable.id });
      if (!integration) throw new Error("Integration creation failed.");
      integrationId = integration.id;
    } else {
      await tx.update(integrationsTable).set({ updatedAt: now })
        .where(and(eq(integrationsTable.id, integrationId), eq(integrationsTable.companyId, companyId)));
    }
    const record = {
      companyId, integrationId, provider: "QUICKBOOKS_ONLINE" as const,
      realmId, status: "connected" as const,
      encryptedAccessToken: encryptToken(tokens.accessToken, companyId),
      encryptedRefreshToken: encryptToken(tokens.refreshToken, companyId),
      accessTokenExpiresAt: new Date(tokens.accessTokenExpiresAt),
      refreshTokenExpiresAt: new Date(tokens.refreshTokenExpiresAt),
      updatedAt: now,
    };
    await tx.insert(qboConnectionsTable).values({ ...record, connectedAt: now })
      .onConflictDoUpdate({ target: qboConnectionsTable.companyId, set: record });
    return companyId;
  });
}

// Server-only entry point for future QBO requests. Lock covers the provider
// request AND both token updates, preserving refresh rotation across instances.
// This does not synchronize any financial transactions.
export async function getValidAccessToken(tenant: Tenant, companyId: string, rejectedAccessToken?: string): Promise<string> {
  await requireCompany(tenant, companyId);
  const result = await db.transaction(async (tx) => {
    const [identity] = await tx.select({ realmId: qboConnectionsTable.realmId }).from(qboConnectionsTable)
      .innerJoin(integrationsTable, eq(integrationsTable.id, qboConnectionsTable.integrationId))
      .innerJoin(companiesTable, eq(companiesTable.id, integrationsTable.companyId))
      .where(and(eq(qboConnectionsTable.companyId, companyId), eq(companiesTable.organizationId, tenant.organizationId)));
    if (!identity) throw new AccessError(404, "QuickBooks connection not found.");
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${identity.realmId}, 0))`);
    const [connection] = await tx.select().from(qboConnectionsTable)
      .innerJoin(integrationsTable, eq(integrationsTable.id, qboConnectionsTable.integrationId))
      .innerJoin(companiesTable, eq(companiesTable.id, integrationsTable.companyId))
      .where(and(eq(qboConnectionsTable.companyId, companyId), eq(companiesTable.organizationId, tenant.organizationId))).for("update");
    if (!connection) throw new AccessError(404, "QuickBooks connection not found.");
    const row = connection.qbo_connections;
    if (row.status === "reconnect_required" || row.refreshTokenExpiresAt <= new Date()) {
      await tx.update(qboConnectionsTable).set({ status: "reconnect_required", updatedAt: new Date() }).where(eq(qboConnectionsTable.companyId, companyId));
      return { reconnect: true as const };
    }
    if (row.accessTokenExpiresAt.getTime() > Date.now() + 60_000) {
      const token = decryptToken(row.encryptedAccessToken, companyId);
      // A provider 401 can invalidate a token before its recorded expiry.
      // If another request already rotated it, reuse that new token rather
      // than refreshing twice. The existing realm/row locks still apply.
      if (!rejectedAccessToken || token !== rejectedAccessToken) return { token };
    }
    const config = getQboConfig();
    if (!config) throw new Error("QuickBooks settings are incomplete.");
    try {
      const tokens = await refreshTokens(config, decryptToken(row.encryptedRefreshToken, companyId));
      await tx.update(qboConnectionsTable).set({
        encryptedAccessToken: encryptToken(tokens.accessToken, companyId),
        encryptedRefreshToken: encryptToken(tokens.refreshToken, companyId),
        accessTokenExpiresAt: new Date(tokens.accessTokenExpiresAt),
        refreshTokenExpiresAt: new Date(tokens.refreshTokenExpiresAt),
        lastRefreshedAt: new Date(), updatedAt: new Date(), status: "connected",
      }).where(eq(qboConnectionsTable.companyId, companyId));
      return { token: tokens.accessToken };
    } catch (error) {
      if (!(error instanceof QboRefreshRevokedError)) throw error;
      await tx.update(qboConnectionsTable).set({ status: "reconnect_required", updatedAt: new Date() }).where(eq(qboConnectionsTable.companyId, companyId));
      return { reconnect: true as const };
    }
  });
  if ("reconnect" in result) throw new QboRefreshRevokedError();
  return result.token;
}