import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { db, pool, organizationsTable, companiesTable, integrationsTable, qboConnectionsTable } from "@workspace/db";
import { AccessError, requireIntegration, type Tenant } from "./access";
import { listCompanies } from "./companies";
import { listCompanyIntegrations } from "./integrations";
import { saveConnection } from "./qbo/token-store";
import { encryptToken } from "./qbo/encryption";

// Exercises real PostgreSQL constraints and scoped services. Declared
// non-QBO providers below are metadata fixtures, not provider integrations.
async function run() {
  if (process.env.NODE_ENV === "production") throw new Error("Development tests must not run in production.");
  process.env.QBO_TOKEN_ENCRYPTION_KEY = randomBytes(32).toString("hex");
  const firm = randomUUID(), otherFirm = randomUUID();
  const company = randomUUID(), sibling = randomUUID(), otherCompany = randomUUID();
  const tenant: Tenant = { userId: randomUUID(), organizationId: firm, organizationName: "Synthetic integration firm", role: "OWNER" };
  const otherTenant = { ...tenant, organizationId: otherFirm };
  const qboId = randomUUID(), siblingQboId = randomUUID(), foreignQboId = randomUUID();
  const storeA = randomUUID(), storeB = randomUUID();
  const sqlState = (code: string) => (error: unknown) => {
    const detail = error as { code?: string; cause?: { code?: string } };
    return (detail.cause?.code ?? detail.code) === code;
  };
  try {
    await db.insert(organizationsTable).values([{ id: firm, name: "Synthetic integration firm" }, { id: otherFirm, name: "Synthetic other firm" }]);
    await db.insert(companiesTable).values([
      { id: company, organizationId: firm, name: "Business" },
      { id: sibling, organizationId: firm, name: "Sibling business" },
      { id: otherCompany, organizationId: otherFirm, name: "Other business" },
    ]);
    await db.insert(integrationsTable).values([
      { id: storeA, companyId: company, provider: "SHOPIFY", name: "Store A" },
      { id: storeB, companyId: company, provider: "SHOPIFY", name: "Store B" },
      { companyId: company, provider: "STRIPE", name: "Processor metadata" },
      { companyId: company, provider: "AMAZON_SP_API", name: "Marketplace metadata" },
      { companyId: company, provider: "OTHER", name: "Other source metadata" },
      { id: qboId, companyId: company, provider: "QUICKBOOKS_ONLINE", name: "Accounting ledger" },
      { id: siblingQboId, companyId: sibling, provider: "QUICKBOOKS_ONLINE", name: "Sibling ledger" },
      { id: foreignQboId, companyId: otherCompany, provider: "QUICKBOOKS_ONLINE", name: "Foreign ledger" },
    ]);
    const sources = await listCompanyIntegrations(tenant, company);
    assert.equal(sources.length, 6);
    assert.equal(sources.filter((i) => i.provider === "SHOPIFY").length, 2, "Multiple instances of a provider must be permitted.");
    assert.equal((await requireIntegration(tenant, storeA, company)).id, storeA);
    await assert.rejects(() => requireIntegration(otherTenant, storeA), AccessError);
    await assert.rejects(() => requireIntegration(tenant, foreignQboId), AccessError);
    await assert.rejects(() => requireIntegration(tenant, storeA, sibling), AccessError);
    await assert.rejects(() => requireIntegration(tenant, "invalid"), AccessError);
    await assert.rejects(() => listCompanyIntegrations(otherTenant, company), AccessError);
    const before = await listCompanies(tenant);
    assert.equal(before.find((c) => c.id === company)?.status, "not_connected", "Metadata is not evidence of provider authorization.");
    assert.equal(before.find((c) => c.id === company)?.integrations.length, 6);
    assert.deepEqual((await listCompanies(otherTenant)).map((c) => c.id), [otherCompany]);
    const record = {
      companyId: company, integrationId: qboId,
      realmId: String(BigInt(`0x${randomBytes(8).toString("hex")}`)),
      encryptedAccessToken: encryptToken("synthetic-access", company),
      encryptedRefreshToken: encryptToken("synthetic-refresh", company),
      accessTokenExpiresAt: new Date(Date.now() + 3600_000),
      refreshTokenExpiresAt: new Date(Date.now() + 86400_000),
    };
    await assert.rejects(() => db.insert(qboConnectionsTable).values({ ...record, integrationId: foreignQboId }), sqlState("23503"));
    await assert.rejects(() => db.insert(qboConnectionsTable).values({ ...record, integrationId: siblingQboId }), sqlState("23503"));
    await assert.rejects(() => db.insert(qboConnectionsTable).values({ ...record, integrationId: storeA }), sqlState("23503"));
    await assert.rejects(() => db.insert(qboConnectionsTable).values({ ...record, integrationId: storeA, provider: "SHOPIFY" }), sqlState("23514"));
    await assert.rejects(() => db.execute(
      // Raw SQL covers the database NOT NULL constraint, not just TS typing.
      // No real credential or user input is present in this statement.
      sql`insert into qbo_connections (company_id, realm_id, encrypted_access_token, encrypted_refresh_token, access_token_expires_at, refresh_token_expires_at)
        values (${company}, ${record.realmId}, 'synthetic', 'synthetic', now(), now())`
    ), sqlState("23502"));
    await db.insert(qboConnectionsTable).values(record);
    await assert.rejects(() => db.update(integrationsTable).set({ companyId: otherCompany }).where(eq(integrationsTable.id, qboId)), sqlState("23503"));
    await assert.rejects(() => db.update(integrationsTable).set({ provider: "STRIPE" }).where(eq(integrationsTable.id, qboId)), sqlState("23503"));
    await assert.rejects(() => db.delete(integrationsTable).where(eq(integrationsTable.id, qboId)), sqlState("23503"));
    const safeSummary = JSON.stringify(await listCompanies(tenant));
    for (const privateValue of ["encryptedAccessToken", "encryptedRefreshToken", "realmId", "synthetic-access", record.realmId]) {
      assert.equal(safeSummary.includes(privateValue), false, "Company/integration summaries must remain credential-free.");
    }
    let providerCalled = false;
    await assert.rejects(() => saveConnection({ ...tenant, role: "MEMBER" }, company, record.realmId, async () => {
      providerCalled = true;
      throw new Error("Must not call provider for a member.");
    }), AccessError);
    assert.equal(providerCalled, false);
    // Preserve the existing connect-new-company path without making a
    // provider account itself the application's Company identity.
    const newCompany = await saveConnection(tenant, null, `${record.realmId}1`, async () => ({
      companyName: "New provider-created business",
      tokens: { accessToken: "new-synthetic", refreshToken: "new-refresh", accessTokenExpiresAt: Date.now() + 3600_000, refreshTokenExpiresAt: Date.now() + 86400_000 },
    }));
    assert.equal((await listCompanyIntegrations(tenant, newCompany))[0]?.provider, "QUICKBOOKS_ONLINE");
    console.info("PASS: multiple provider instances, provider-neutral Company summaries, scoped integration access, cross-company/provider FK protection, required association, safe metadata and MEMBER mutation denial.");
  } finally {
    const owned = await db.select({ id: companiesTable.id }).from(companiesTable).where(inArray(companiesTable.organizationId, [firm, otherFirm]));
    const ids = owned.map((c) => c.id);
    await db.delete(qboConnectionsTable).where(inArray(qboConnectionsTable.companyId, ids));
    await db.delete(integrationsTable).where(inArray(integrationsTable.companyId, ids));
    await db.delete(companiesTable).where(inArray(companiesTable.id, ids));
    await db.delete(organizationsTable).where(inArray(organizationsTable.id, [firm, otherFirm]));
    await pool.end();
  }
}
run().catch((error) => { console.error(error); process.exitCode = 1; });