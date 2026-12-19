import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import {
  db, pool, organizationsTable, organizationMembershipsTable, usersTable,
  companiesTable, integrationsTable, qboConnectionsTable, companyReportTemplatesTable,
  reportTemplatesTable, reportSectionsTable, reportLinesTable,
} from "@workspace/db";
import { AccessError, type Tenant } from "./access";
import { canBootstrapFirm } from "./bootstrap-policy";
import { resolveTenantMembership } from "./tenant-membership";
import { getChartData } from "./accounting/service";
import { ensureReportingTemplate } from "./accounting/reporting";
import { statementStorage } from "./accounting/statement-storage";
import { getQboCompanyStatuses, saveConnection } from "./qbo/token-store";
import { connectionIdentity } from "./financial/service";

async function run() {
  if (process.env.NODE_ENV === "production") throw new Error("Development-only authorization regression.");
  // Known synthetic values, isolated to this short-lived test process.
  process.env.QBO_TOKEN_ENCRYPTION_KEY = randomBytes(32).toString("hex");
  process.env.QBO_CLIENT_ID = "synthetic-phase2a-client";
  process.env.QBO_CLIENT_SECRET = "synthetic-phase2a-secret";
  process.env.QBO_REDIRECT_URI = "https://example.com/api/qbo/callback";
  const org = randomUUID(), foreignOrg = randomUUID();
  const company = randomUUID(), pending = randomUUID(), foreignCompany = randomUUID();
  const userIds = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const clerkIds = Array.from({ length: 5 }, () => `user_phase2a${randomUUID().replaceAll("-", "")}`);
  process.env.CFO_FIRST_OWNER_CLERK_USER_ID = clerkIds[4]!;
  const tenant: Tenant = { userId: userIds[0]!, organizationId: org, organizationName: "Synthetic authorization firm", role: "OWNER" };
  const admin: Tenant = { ...tenant, userId: userIds[1]!, role: "ADMIN" };
  const member: Tenant = { ...tenant, userId: userIds[2]!, role: "MEMBER" };
  const foreign: Tenant = { ...tenant, userId: userIds[3]!, organizationId: foreignOrg };
  const originalFetch = globalThis.fetch;
  let providerCalls = 0, passed = 0;
  globalThis.fetch = async () => { providerCalls++; throw new Error("No provider calls allowed in authorization regression."); };
  async function check(name: string, fn: () => Promise<void> | void) {
    await fn(); passed++; console.info(`PASS: ${name}`);
  }
  async function templateState() {
    const templates = await db.select().from(reportTemplatesTable)
      .where(inArray(reportTemplatesTable.organizationId, [org, foreignOrg])).orderBy(reportTemplatesTable.id);
    const ids = templates.map(t => t.id);
    const sections = ids.length ? await db.select().from(reportSectionsTable)
      .where(inArray(reportSectionsTable.templateId, ids)).orderBy(reportSectionsTable.id) : [];
    const lines = ids.length ? await db.select().from(reportLinesTable)
      .where(inArray(reportLinesTable.templateId, ids)).orderBy(reportLinesTable.id) : [];
    const assignments = await Promise.all((["PROFIT_AND_LOSS", "BALANCE_SHEET"] as const).map(async type => {
      const table = statementStorage(type).assignments;
      return db.select().from(table).where(inArray(table.companyId, [company, pending, foreignCompany])).orderBy(table.companyId);
    }));
    return { templates, sections, lines, assignments };
  }
  try {
    await check("first-owner policy fails closed without an exact designated server identity", () => {
      assert.equal(canBootstrapFirm("user_owner123", undefined), false);
      assert.equal(canBootstrapFirm("user_attacker123", "user_owner123"), false);
      assert.equal(canBootstrapFirm("user_owner123", "   "), false);
      assert.equal(canBootstrapFirm("owner", "owner"), false);
      assert.equal(canBootstrapFirm("user_owner123", " user_owner123 "), true);
    });
    await db.insert(organizationsTable).values([
      { id: org, name: tenant.organizationName }, { id: foreignOrg, name: "Synthetic foreign firm" },
    ]);
    await db.insert(usersTable).values(userIds.map((id, i) => ({ id, clerkId: clerkIds[i]! })));
    await db.insert(organizationMembershipsTable).values([
      { userId: tenant.userId, organizationId: org, role: "OWNER" },
      { userId: admin.userId, organizationId: org, role: "ADMIN" },
      { userId: member.userId, organizationId: org, role: "MEMBER" },
      { userId: foreign.userId, organizationId: foreignOrg, role: "OWNER" },
    ]);
    await db.insert(companiesTable).values([
      { id: company, organizationId: org, name: "Synthetic assigned company" },
      { id: pending, organizationId: org, name: "Synthetic pending company" },
      { id: foreignCompany, organizationId: foreignOrg, name: "Synthetic foreign company" },
    ]);
    const beforeEmpty = await templateState();
    await check("MEMBER P&L and Balance Sheet reads neither provision templates nor assignments", async () => {
      for (const type of ["PROFIT_AND_LOSS", "BALANCE_SHEET"] as const) {
        const data = await getChartData(member, pending, type, true);
        assert.equal(data.template.initialized, false);
        assert.equal(data.template.id, "");
        assert.deepEqual(data.template.lines, []);
        assert.equal(data.canManage, false);
      }
      assert.deepEqual(await templateState(), beforeEmpty);
      await assert.rejects(() => ensureReportingTemplate(member, company), AccessError);
    });
    await check("OWNER and ADMIN retain template initialization permissions", async () => {
      const ownerData = await getChartData(tenant, company);
      const adminData = await getChartData(admin, pending);
      assert.equal(ownerData.template.initialized, true);
      assert.equal(adminData.template.id, ownerData.template.id);
      assert.equal(adminData.canManage, true);
    });
    const [template] = await db.select().from(reportTemplatesTable).where(eq(reportTemplatesTable.organizationId, org));
    assert.ok(template);
    await db.update(reportTemplatesTable).set({ defaultsVersion: 0 }).where(eq(reportTemplatesTable.id, template.id));
    const beforeLegacy = await templateState();
    await check("MEMBER reads do not upgrade legacy defaults or modify hierarchy/assignments", async () => {
      const data = await getChartData(member, company, "PROFIT_AND_LOSS", true);
      assert.equal(data.template.id, template.id);
      assert.ok(data.template.lines.length > 0);
      await assert.rejects(() => ensureReportingTemplate(member, company), AccessError);
      assert.deepEqual(await templateState(), beforeLegacy);
    });
    await check("ADMIN can still upgrade existing shared defaults", async () => {
      await getChartData(admin, company);
      const [row] = await db.select().from(reportTemplatesTable).where(eq(reportTemplatesTable.id, template.id));
      assert.equal(row?.defaultsVersion, 1);
    });
    const pair = () => ({
      accessToken: "synthetic-access", refreshToken: "synthetic-refresh",
      accessTokenExpiresAt: Date.now() - 60_000, refreshTokenExpiresAt: Date.now() + 86400_000,
    });
    const realm = `phase2a-${randomUUID()}`, foreignRealm = `phase2a-${randomUUID()}`;
    await saveConnection(tenant, company, realm, async () => ({ companyName: "Synthetic", tokens: pair() }));
    await saveConnection(foreign, foreignCompany, foreignRealm, async () => ({ companyName: "Synthetic foreign", tokens: pair() }));
    const beforeStatus = await db.select().from(qboConnectionsTable)
      .where(inArray(qboConnectionsTable.companyId, [company, foreignCompany])).orderBy(qboConnectionsTable.companyId);
    await check("status GET for every role makes zero provider calls and leaves expired credentials untouched", async () => {
      for (const actor of [tenant, admin, member]) {
        const statuses = await getQboCompanyStatuses(actor);
        assert.equal(statuses.get(company)?.status, "connected");
        assert.equal(statuses.has(foreignCompany), false);
      }
      assert.equal(providerCalls, 0);
      assert.deepEqual(await db.select().from(qboConnectionsTable)
        .where(inArray(qboConnectionsTable.companyId, [company, foreignCompany])).orderBy(qboConnectionsTable.companyId), beforeStatus);
    });
    await check("identity helper independently enforces firm/company scope and isolates two realms", async () => {
      const own = await connectionIdentity(member, company);
      const other = await connectionIdentity(foreign, foreignCompany);
      assert.equal(own?.realmId, realm); assert.equal(other?.realmId, foreignRealm);
      assert.notEqual(own?.sourceIdentity, other?.sourceIdentity);
      assert.notEqual(own?.integrationId, other?.integrationId);
      assert.equal(await connectionIdentity(member, pending), null);
      await assert.rejects(() => connectionIdentity(member, foreignCompany), (e: unknown) => e instanceof AccessError && e.status === 404);
      await assert.rejects(() => connectionIdentity(foreign, company), AccessError);
      await assert.rejects(() => connectionIdentity(tenant, "invalid-company"), AccessError);
      await assert.rejects(() => getChartData(member, foreignCompany), AccessError);
    });
    await check("persisted membership roles are preserved; even a designated user cannot auto-join an existing firm", async () => {
      for (let i = 0; i < 3; i++) {
        const membership = await resolveTenantMembership(clerkIds[i]!);
        assert.equal(membership?.role, (["OWNER", "ADMIN", "MEMBER"] as const)[i]);
        assert.equal(membership?.organizationId, org);
      }
      assert.equal(await resolveTenantMembership(clerkIds[4]!), null);
      const [newUser] = await db.select().from(usersTable).where(eq(usersTable.clerkId, clerkIds[4]!));
      assert.ok(newUser, "Unassigned sign-in persists without privilege escalation.");
      assert.deepEqual(await db.select().from(organizationMembershipsTable)
        .where(eq(organizationMembershipsTable.userId, newUser.id)), []);
    });
    assert.equal(providerCalls, 0);
    console.info(`PASS: ${passed} authorization groups; zero provider calls; synthetic development fixtures only.`);
  } finally {
    globalThis.fetch = originalFetch;
    await db.delete(companyReportTemplatesTable).where(inArray(companyReportTemplatesTable.companyId, [company, pending, foreignCompany]));
    const templates = await db.select({ id: reportTemplatesTable.id }).from(reportTemplatesTable)
      .where(inArray(reportTemplatesTable.organizationId, [org, foreignOrg]));
    const ids = templates.map(t => t.id);
    if (ids.length) {
      await db.delete(reportLinesTable).where(inArray(reportLinesTable.templateId, ids));
      await db.delete(reportSectionsTable).where(inArray(reportSectionsTable.templateId, ids));
      await db.delete(reportTemplatesTable).where(inArray(reportTemplatesTable.id, ids));
    }
    await db.delete(qboConnectionsTable).where(inArray(qboConnectionsTable.companyId, [company, foreignCompany]));
    await db.delete(integrationsTable).where(inArray(integrationsTable.companyId, [company, foreignCompany]));
    await db.delete(companiesTable).where(inArray(companiesTable.id, [company, pending, foreignCompany]));
    await db.delete(organizationMembershipsTable).where(inArray(organizationMembershipsTable.organizationId, [org, foreignOrg]));
    await db.delete(organizationsTable).where(inArray(organizationsTable.id, [org, foreignOrg]));
    await db.delete(usersTable).where(inArray(usersTable.clerkId, clerkIds));
    await pool.end();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
