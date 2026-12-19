import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { db, pool, companiesTable, organizationsTable, integrationsTable, qboConnectionsTable, qboOAuthStatesTable, usersTable, syncRunsTable } from "@workspace/db";
import { assertEncryptionConfigured, encryptToken, decryptToken } from "./encryption";
import { getValidAccessToken, saveConnection } from "./token-store";
import { listCompanies } from "../companies";
import { AccessError, requireCompany, requireIntegration, type Tenant } from "../access";
import { QboRefreshRevokedError } from "./oauth";
import { saveOAuthState, consumeOAuthState } from "./state-store";

// Run in an isolated process with the react-server condition (esbuild can
// bundle this file). Uses ONLY random synthetic development fixtures. The
// encryption key and fake provider credentials exist only for this process.
async function run() {
if (process.env.NODE_ENV === "production") throw new Error("Development-only synthetic QBO regression.");
if (process.env.CFO_TEST_USE_CONFIGURED_KEY === "1") {
  assertEncryptionConfigured();
} else {
  process.env.QBO_TOKEN_ENCRYPTION_KEY = randomBytes(32).toString("hex");
}
process.env.QBO_CLIENT_ID = "test-client";
process.env.QBO_CLIENT_SECRET = "test-secret";
process.env.QBO_REDIRECT_URI = "https://example.com/api/qbo/callback";

const firstOrgId = randomUUID();
const secondOrgId = randomUUID();
const companyId = randomUUID();
const otherCompanyId = randomUUID();
const tenant: Tenant = { userId: randomUUID(), organizationId: firstOrgId, organizationName: "Synthetic test firm", role: "OWNER" };
const otherTenant: Tenant = { ...tenant, organizationId: secondOrgId };
const realmId = String(BigInt(`0x${randomBytes(8).toString("hex")}`));
const originalFetch = globalThis.fetch;
let additionalCompanyId: string | undefined;

try {
  const encrypted = encryptToken("synthetic-token", companyId);
  assert.equal(decryptToken(encrypted, companyId), "synthetic-token");
  assert.notEqual(encryptToken("synthetic-token", companyId), encrypted);
  assert.throws(() => decryptToken(encrypted, otherCompanyId));
  const tampered = encrypted.split(".");
  tampered[3] = Buffer.from("tampered").toString("base64");
  assert.throws(() => decryptToken(tampered.join("."), companyId));

  await db.insert(organizationsTable).values([
    { id: firstOrgId, name: `Synthetic persistence ${firstOrgId}` },
    { id: secondOrgId, name: `Synthetic isolation ${secondOrgId}` },
  ]);
  await db.insert(companiesTable).values([
    { id: companyId, name: "Synthetic company", organizationId: firstOrgId },
    { id: otherCompanyId, name: "Other synthetic company", organizationId: secondOrgId },
  ]);
  await db.insert(usersTable).values({ id: tenant.userId, clerkId: `synthetic-${tenant.userId}` });
  const state = randomBytes(32).toString("base64url");
  await saveOAuthState(tenant, state, companyId);
  assert.equal(await consumeOAuthState({ ...tenant, userId: randomUUID() }, state), undefined, "A different user in the same tenant cannot consume OAuth state.");
  assert.equal(await consumeOAuthState(otherTenant, state), undefined, "A different tenant cannot consume OAuth state.");
  const intent = await consumeOAuthState(tenant, state);
  assert.equal(intent?.companyId, companyId);
  assert.equal(await consumeOAuthState(tenant, state), undefined, "OAuth state must be single-use.");
  await saveOAuthState(tenant, state, companyId);
  await db.update(qboOAuthStatesTable).set({ expiresAt: new Date(0) }).where(eq(qboOAuthStatesTable.userId, tenant.userId));
  assert.equal(await consumeOAuthState(tenant, state), undefined, "Expired OAuth state must be rejected.");
  await saveConnection(tenant, companyId, realmId, async () => ({ companyName: "Synthetic company", tokens: {
    accessToken: "synthetic-access", refreshToken: "synthetic-refresh",
    accessTokenExpiresAt: Date.now() - 1000, refreshTokenExpiresAt: Date.now() + 86400_000,
  } }));
  const [saved] = await db.select().from(qboConnectionsTable).where(eq(qboConnectionsTable.companyId, companyId));
  assert.ok(saved);
  assert.ok(saved.integrationId);
  const [integration] = await db.select().from(integrationsTable).where(eq(integrationsTable.id, saved.integrationId));
  assert.equal(integration?.companyId, companyId);
  assert.equal(integration?.provider, "QUICKBOOKS_ONLINE");
  assert.equal(saved.encryptedAccessToken.includes("synthetic-access"), false);
  assert.equal(decryptToken(saved.encryptedRefreshToken, companyId), "synthetic-refresh");
  assert.equal(saved.lastSuccessfulSyncAt, null);
  await assert.rejects(() => getValidAccessToken(otherTenant, companyId), AccessError);
  await assert.rejects(() => saveConnection(otherTenant, otherCompanyId, realmId, async () => ({ companyName: "Other", tokens: {
    accessToken: "not-stored", refreshToken: "not-stored", accessTokenExpiresAt: Date.now() + 10000,
    refreshTokenExpiresAt: Date.now() + 10000,
  } })), AccessError);

  let refreshCalls = 0;
  globalThis.fetch = async (_input, init) => {
    refreshCalls++;
    const form = init?.body as URLSearchParams;
    assert.equal(form.get("grant_type"), "refresh_token");
    assert.equal(form.get("refresh_token"), "synthetic-refresh");
    await new Promise((resolve) => setTimeout(resolve, 40));
    return Response.json({ access_token: "rotated-access", refresh_token: "rotated-refresh", expires_in: 3600, x_refresh_token_expires_in: 86400 });
  };
  const results = await Promise.all([getValidAccessToken(tenant, companyId), getValidAccessToken(tenant, companyId)]);
  assert.deepEqual(results, ["rotated-access", "rotated-access"]);
  assert.equal(refreshCalls, 1, "Concurrent requests must share one refresh under the DB lock.");
  const [rotated] = await db.select().from(qboConnectionsTable).where(eq(qboConnectionsTable.companyId, companyId));
  assert.equal(rotated?.integrationId, saved.integrationId, "Refresh must retain the integration identity.");
  assert.ok(rotated?.lastRefreshedAt);
  assert.equal(decryptToken(rotated.encryptedRefreshToken, companyId), "rotated-refresh");
  assert.equal(rotated.lastSuccessfulSyncAt, null);

  // Hold a reconnect in its provider phase, then request a refresh. Refresh
  // must wait and use the pair returned by that reconnect, never the old one.
  await db.update(qboConnectionsTable).set({ accessTokenExpiresAt: new Date(0) }).where(eq(qboConnectionsTable.companyId, companyId));
  let announceAcquired!: () => void;
  let releaseReconnect!: () => void;
  const acquired = new Promise<void>((resolve) => { announceAcquired = resolve; });
  const release = new Promise<void>((resolve) => { releaseReconnect = resolve; });
  const reconnect = saveConnection(tenant, companyId, realmId, async () => {
    announceAcquired();
    await release;
    return { companyName: "Synthetic company", tokens: {
      accessToken: "reconnect-access", refreshToken: "reconnect-refresh",
      accessTokenExpiresAt: Date.now() - 1000, refreshTokenExpiresAt: Date.now() + 86400_000,
    } };
  });
  await acquired;
  let racedRefreshCalls = 0;
  globalThis.fetch = async (_input, init) => {
    racedRefreshCalls++;
    assert.equal((init?.body as URLSearchParams).get("refresh_token"), "reconnect-refresh");
    return Response.json({ access_token: "after-reconnect-access", refresh_token: "after-reconnect-refresh", expires_in: 3600, x_refresh_token_expires_in: 86400 });
  };
  const racingRefresh = getValidAccessToken(tenant, companyId);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(racedRefreshCalls, 0, "Refresh provider call must wait for reconnect persistence.");
  releaseReconnect();
  await reconnect;
  assert.equal(await racingRefresh, "after-reconnect-access");
  assert.equal(racedRefreshCalls, 1);
  const [afterRace] = await db.select().from(qboConnectionsTable).where(eq(qboConnectionsTable.companyId, companyId));
  assert.equal(afterRace?.integrationId, saved.integrationId, "Reconnect must reuse the integration, not duplicate it.");
  assert.equal(decryptToken(afterRace!.encryptedRefreshToken, companyId), "after-reconnect-refresh");

  await db.update(qboConnectionsTable).set({ accessTokenExpiresAt: new Date(0) }).where(eq(qboConnectionsTable.companyId, companyId));
  let statusProviderCalls = 0;
  globalThis.fetch = async () => { statusProviderCalls++; return new Response(null, { status: 503 }); };
  const unavailable = await listCompanies(tenant);
  assert.equal(unavailable[0]?.refreshUnavailable, false, "Status GET does not attempt a refresh.");
  assert.equal(statusProviderCalls, 0, "Status GET must never contact the token endpoint.");
  const [preserved] = await db.select().from(qboConnectionsTable).where(eq(qboConnectionsTable.companyId, companyId));
  assert.equal(preserved?.encryptedRefreshToken, afterRace?.encryptedRefreshToken);
  assert.equal(preserved?.status, "connected", "Temporary outages must not revoke a valid connection.");
  globalThis.fetch = async () => Response.json({ error: "invalid_grant" }, { status: 400 });
  await assert.rejects(() => getValidAccessToken(tenant, companyId), QboRefreshRevokedError);
  const [revoked] = await db.select().from(qboConnectionsTable).where(eq(qboConnectionsTable.companyId, companyId));
  assert.equal(revoked?.status, "reconnect_required", "Reconnect state must commit before the helper throws.");
  assert.deepEqual((await listCompanies(otherTenant)).map((row) => row.id), [otherCompanyId]);

  await db.delete(qboConnectionsTable).where(eq(qboConnectionsTable.companyId, companyId));
  await db.delete(integrationsTable).where(eq(integrationsTable.companyId, companyId));
  let startFirstLink!: () => void;
  let finishFirstLink!: () => void;
  const firstLinkStarted = new Promise<void>((resolve) => { startFirstLink = resolve; });
  const firstLinkRelease = new Promise<void>((resolve) => { finishFirstLink = resolve; });
  const tokenPair = { accessToken: "first-link", refreshToken: "first-link-refresh", accessTokenExpiresAt: Date.now() + 3600_000, refreshTokenExpiresAt: Date.now() + 86400_000 };
  const firstLink = saveConnection(tenant, companyId, realmId, async () => {
    startFirstLink();
    await firstLinkRelease;
    return { companyName: "Synthetic company", tokens: tokenPair };
  });
  await firstLinkStarted;
  let secondProviderCalled = false;
  const secondLink = saveConnection(tenant, companyId, `${realmId}1`, async () => {
    secondProviderCalled = true;
    return { companyName: "Wrong company", tokens: tokenPair };
  });
  const secondRejected = assert.rejects(() => secondLink, AccessError);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(secondProviderCalled, false);
  finishFirstLink();
  await firstLink;
  await secondRejected;
  assert.equal(secondProviderCalled, false, "Conflicting first links must be rejected before exchanging a provider code.");
  const [firstLinked] = await db.select().from(qboConnectionsTable).where(eq(qboConnectionsTable.companyId, companyId));
  assert.equal(firstLinked?.realmId, realmId);
  assert.equal((await db.select().from(integrationsTable).where(eq(integrationsTable.companyId, companyId))).length, 1, "Conflicting first links must not create duplicate integrations.");
  // A second distinct realm in this firm must create its own company,
  // integration and encrypted credentials, without altering the first ledger.
  const [beforeAdditional] = await db.select().from(qboConnectionsTable).where(eq(qboConnectionsTable.companyId, companyId));
  const secondRealm = `${realmId}2`;
  additionalCompanyId = await saveConnection(tenant, null, secondRealm, async () => ({
    companyName: "Additional synthetic company", tokens: { ...tokenPair, accessToken: "additional-access", refreshToken: "additional-refresh" },
  }));
  assert.notEqual(additionalCompanyId, companyId);
  const [additional] = await db.select().from(qboConnectionsTable).where(eq(qboConnectionsTable.companyId, additionalCompanyId));
  assert.ok(additional);
  assert.notEqual(additional.integrationId, beforeAdditional!.integrationId);
  assert.equal(decryptToken(additional.encryptedRefreshToken, additionalCompanyId), "additional-refresh");
  assert.throws(() => decryptToken(additional.encryptedRefreshToken, companyId));
  let duplicateProviderCalled = false;
  const unexpectedAcquisition = async () => { duplicateProviderCalled = true; return { companyName: "Must not connect", tokens: tokenPair }; };
  await assert.rejects(() => saveConnection(tenant, companyId, secondRealm, unexpectedAcquisition), AccessError);
  await assert.rejects(() => saveConnection(otherTenant, otherCompanyId, secondRealm, unexpectedAcquisition), AccessError);
  await assert.rejects(() => saveConnection({ ...tenant, role: "MEMBER" }, additionalCompanyId!, secondRealm, unexpectedAcquisition), AccessError);
  assert.equal(duplicateProviderCalled, false);
  assert.equal(await saveConnection(tenant, null, secondRealm, async () => ({
    companyName: "Additional synthetic company", tokens: { ...tokenPair, accessToken: "additional-reconnected", refreshToken: "additional-reconnected-refresh" },
  })), additionalCompanyId, "Authorized reconnect must reuse the existing second company.");
  const [reconnectedAdditional] = await db.select().from(qboConnectionsTable).where(eq(qboConnectionsTable.companyId, additionalCompanyId));
  assert.equal(reconnectedAdditional!.integrationId, additional.integrationId);
  assert.equal(decryptToken(reconnectedAdditional!.encryptedRefreshToken, additionalCompanyId), "additional-reconnected-refresh");
  const [afterAdditional] = await db.select().from(qboConnectionsTable).where(eq(qboConnectionsTable.companyId, companyId));
  assert.deepEqual(afterAdditional, beforeAdditional, "Connecting/reconnecting B must leave A's entire connection untouched.");
  await assert.rejects(() => requireCompany(otherTenant, additionalCompanyId!), AccessError);
  await assert.rejects(() => requireIntegration(otherTenant, additional.integrationId), AccessError);
  await assert.rejects(() => getValidAccessToken(otherTenant, additionalCompanyId!), AccessError);
  await db.insert(syncRunsTable).values([
    { companyId: additionalCompanyId, integrationId: additional.integrationId, syncType: "QBO_CHART_OF_ACCOUNTS",
      initiatedByUserId: tenant.userId, status: "succeeded", finishedAt: new Date("2026-01-01T12:00:00Z") },
    { companyId: additionalCompanyId, integrationId: additional.integrationId, syncType: "QBO_CHART_OF_ACCOUNTS",
      initiatedByUserId: tenant.userId, status: "failed", finishedAt: new Date("2026-01-02T12:00:00Z") },
    { companyId: additionalCompanyId, integrationId: additional.integrationId, syncType: "UNRELATED_FUTURE_SYNC",
      initiatedByUserId: tenant.userId, status: "succeeded", finishedAt: new Date("2026-01-03T12:00:00Z") },
  ]);
  let readProviderCalls = 0;
  globalThis.fetch = async () => { readProviderCalls++; throw new Error("Read-only multi-company checks must not call QuickBooks."); };
  const owned = await listCompanies(tenant);
  assert.deepEqual(new Set(owned.map(c => c.id)), new Set([companyId, additionalCompanyId]));
  assert.equal(owned.find(c => c.id === additionalCompanyId)?.lastSuccessfulAccountSyncAt, "2026-01-01T12:00:00.000Z");
  assert.deepEqual((await listCompanies(otherTenant)).map(c => c.id), [otherCompanyId]);
  const serialized = JSON.stringify(owned);
  for (const secret of ["realmId", "encryptedAccessToken", "encryptedRefreshToken", "additional-reconnected-refresh"]) assert.equal(serialized.includes(secret), false);
  assert.equal(readProviderCalls, 0);
  console.info("PASS: encryption, tenant isolation, distinct multi-company realms, duplicate prevention, independent reconnection, safe company metadata, account-sync timestamps, integration association/reuse, concurrent refresh/reconnect/first-link rotation, transient failure and revoked-token handling.");
} finally {
  globalThis.fetch = originalFetch;
  if (additionalCompanyId) {
    await db.delete(syncRunsTable).where(eq(syncRunsTable.companyId, additionalCompanyId));
    await db.delete(qboConnectionsTable).where(eq(qboConnectionsTable.companyId, additionalCompanyId));
    await db.delete(integrationsTable).where(eq(integrationsTable.companyId, additionalCompanyId));
    await db.delete(companiesTable).where(eq(companiesTable.id, additionalCompanyId));
  }
  await db.delete(qboOAuthStatesTable).where(eq(qboOAuthStatesTable.userId, tenant.userId));
  await db.delete(qboConnectionsTable).where(eq(qboConnectionsTable.companyId, companyId));
  await db.delete(integrationsTable).where(inArray(integrationsTable.companyId, [companyId, otherCompanyId]));
  await db.delete(companiesTable).where(and(inArray(companiesTable.organizationId, [firstOrgId, secondOrgId]), inArray(companiesTable.id, [companyId, otherCompanyId])));
  await db.delete(organizationsTable).where(inArray(organizationsTable.id, [firstOrgId, secondOrgId]));
  await db.delete(usersTable).where(eq(usersTable.id, tenant.userId));
  await pool.end();
}
}
run().catch((error) => { console.error(error); process.exitCode = 1; });