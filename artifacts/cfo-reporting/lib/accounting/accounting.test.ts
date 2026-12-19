import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { db, pool, organizationsTable, usersTable, companiesTable, integrationsTable, qboConnectionsTable, accountsTable, syncRunsTable, accountSourceEventsTable, accountMappingsTable, companyReportTemplatesTable, reportTemplatesTable, reportSectionsTable, reportLinesTable } from "@workspace/db";
import { AccessError, type Tenant } from "../access";
import { saveConnection } from "../qbo/token-store";
import { getChartData } from "./service";
import { saveMappings, editReporting } from "./reporting";
import { syncChartOfAccounts } from "./sync";
import { AccountingError } from "./errors";
import { exactMoney, parseAccountResponse, retrieveAllAccounts } from "./qbo-accounts";

async function run() {
  if (process.env.NODE_ENV === "production") throw new Error("Run against development only.");
  process.env.QBO_TOKEN_ENCRYPTION_KEY = randomBytes(32).toString("hex");
  process.env.QBO_CLIENT_ID = "synthetic-client"; process.env.QBO_CLIENT_SECRET = "synthetic-secret";
  process.env.QBO_REDIRECT_URI = "https://example.com/api/qbo/callback";
  const org = randomUUID(), foreignOrg = randomUUID(), company = randomUUID(), sibling = randomUUID(), foreignCompany = randomUUID(), user = randomUUID();
  const tenant: Tenant = { userId: user, organizationId: org, organizationName: "Synthetic accounting firm", role: "OWNER" };
  const member: Tenant = { ...tenant, role: "MEMBER" }, admin: Tenant = { ...tenant, role: "ADMIN" };
  const foreign: Tenant = { ...tenant, organizationId: foreignOrg };
  const originalFetch = globalThis.fetch;
  const root = { Id: "10", Name: "Revenue", FullyQualifiedName: "Revenue", AccountType: "Income", AccountSubType: "SalesOfProductIncome", Active: true, SubAccount: false, SyncToken: "1" };
  const child = { ...root, Id: "11", Name: "Web Sales", FullyQualifiedName: "Revenue:Web Sales", SubAccount: true, ParentRef: { value: "10" }, AcctNum: "4000", CurrentBalance: "1000000000000000.12345678" };
  const inactive = { Id: "12", Name: "Old fees", AccountType: "Expense", AccountSubType: "BankCharges", Active: false };
  const source = [root, child, inactive];
  function provider(rows: unknown[] = source) {
    globalThis.fetch = async (url) => {
      assert.equal(new URL(String(url)).hostname, "sandbox-quickbooks.api.intuit.com");
      return Response.json({ QueryResponse: { Account: rows, startPosition: 1 } });
    };
  }
  try {
    const lexical = parseAccountResponse('{"CurrentBalance":1000000000000000.12345678}') as { CurrentBalance: string };
    assert.equal(lexical.CurrentBalance, "1000000000000000.12345678");
    assert.equal(exactMoney("1.23e2"), "123");
    assert.throws(() => exactMoney("1.123456789"), AccountingError);
    const page = Array.from({ length: 1000 }, (_, n) => ({ ...root, Id: String(n + 1) }));
    let pageCalls = 0;
    globalThis.fetch = async (url) => {
      const query = new URL(String(url)).searchParams.get("query")!;
      assert.match(query, /Active IN \(true, false\)/);
      assert.match(query, /MAXRESULTS 1000/);
      pageCalls++;
      if (pageCalls === 1) { assert.match(query, /STARTPOSITION 1 /); return Response.json({ QueryResponse: { Account: page, startPosition: 1 } }); }
      assert.match(query, /STARTPOSITION 1001 /);
      return Response.json({ QueryResponse: { Account: [{ ...root, Id: "1001" }], startPosition: 1001 } });
    };
    assert.equal((await retrieveAllAccounts("synthetic", async () => "synthetic-token", () => {})).length, 1001);
    assert.equal(pageCalls, 2);
    await db.insert(organizationsTable).values([{ id: org, name: "Synthetic accounting firm" }, { id: foreignOrg, name: "Synthetic foreign accounting firm" }]);
    await db.insert(usersTable).values({ id: user, clerkId: `synthetic-${user}` });
    await db.insert(companiesTable).values([
      { id: company, organizationId: org, name: "Synthetic business" }, { id: sibling, organizationId: org, name: "Synthetic sibling" },
      { id: foreignCompany, organizationId: foreignOrg, name: "Synthetic foreign business" },
    ]);
    const realm = String(BigInt(`0x${randomBytes(8).toString("hex")}`));
    await saveConnection(tenant, company, realm, async () => ({
      companyName: "Synthetic business", tokens: { accessToken: "synthetic-access", refreshToken: "synthetic-refresh", accessTokenExpiresAt: Date.now() + 3600_000, refreshTokenExpiresAt: Date.now() + 86400_000 },
    }));
    const notInitialized = await getChartData(member, company);
    assert.equal(notInitialized.template.initialized, false);
    assert.equal(notInitialized.template.sections.length, 0);
    await getChartData(tenant, company);
    const empty = await getChartData(member, company);
    assert.equal(empty.accounts.length, 0); assert.equal(empty.template.sections.length, 7); assert.equal(empty.canManage, false);
    assert.equal((await getChartData(tenant, sibling)).template.id, empty.template.id, "Templates reusable; mappings must not be shared.");
    const foreignChart = await getChartData(foreign, foreignCompany);
    await assert.rejects(() => getChartData(foreign, company), AccessError);
    provider();
    await assert.rejects(() => syncChartOfAccounts(member, company), AccessError);
    await assert.rejects(() => syncChartOfAccounts(foreign, company), AccessError);
    const first = await syncChartOfAccounts(admin, company);
    assert.equal(first.recordsCreated, 3); assert.equal(first.recordsRetrieved, 3);
    let chart = await getChartData(tenant, company);
    const parentRow = chart.accounts.find((a) => a.qboAccountId === "10")!, childRow = chart.accounts.find((a) => a.qboAccountId === "11")!;
    assert.equal(childRow.parentAccountId, parentRow.id); assert.equal(parentRow.accountNumber, null);
    const [storedChild] = await db.select().from(accountsTable).where(eq(accountsTable.id, childRow.id));
    assert.equal(storedChild?.currentBalance, "1000000000000000.12345678");
    assert.ok(chart.accounts.every((a) => a.reportLineId === null), "Do not automatically map names.");
    const detail = chart.template.lines.find((l) => l.kind === "DETAIL")!, computed = chart.template.lines.find((l) => l.kind === "CALCULATED")!;
    const fkViolation = (error: unknown) => (error as { cause?: { code?: string } }).cause?.code === "23503";
    await assert.rejects(() => db.insert(accountMappingsTable).values({ companyId: sibling, accountId: parentRow.id, templateId: chart.template.id, reportLineId: detail.id, mappedByUserId: user }), fkViolation);
    await assert.rejects(() => db.insert(companyReportTemplatesTable).values({ companyId: foreignCompany, organizationId: foreignOrg, templateId: chart.template.id }).onConflictDoUpdate({ target: companyReportTemplatesTable.companyId, set: { templateId: chart.template.id } }), fkViolation);
    await assert.rejects(() => saveMappings(member, company, { accountIds: [parentRow.id], reportLineId: detail.id }), AccessError);
    await assert.rejects(() => editReporting(member, company, { action: "renameTemplate", name: "Forbidden" }), AccessError);
    await assert.rejects(() => saveMappings(tenant, sibling, { accountIds: [parentRow.id], reportLineId: detail.id }), AccessError);
    await assert.rejects(() => saveMappings(tenant, company, { accountIds: [parentRow.id], reportLineId: foreignChart.template.lines[0]!.id }), AccessError);
    await assert.rejects(() => saveMappings(tenant, company, { accountIds: [parentRow.id], reportLineId: computed.id }), AccountingError);
    await saveMappings(admin, company, { accountIds: [parentRow.id, childRow.id], reportLineId: detail.id });
    const eventCount = (await db.select().from(accountSourceEventsTable).where(eq(accountSourceEventsTable.companyId, company))).length;
    const repeated = await syncChartOfAccounts(tenant, company);
    assert.equal(repeated.recordsCreated, 0); assert.equal(repeated.recordsUpdated, 0);
    chart = await getChartData(tenant, company);
    assert.equal(chart.accounts.length, 3); assert.equal(chart.accounts.find((a) => a.qboAccountId === "10")?.id, parentRow.id);
    assert.equal(chart.accounts.filter((a) => a.reportLineId === detail.id).length, 2);
    assert.equal((await db.select().from(accountSourceEventsTable).where(eq(accountSourceEventsTable.companyId, company))).length, eventCount);
    provider([{ ...root, Active: false }, inactive]);
    const changed = await syncChartOfAccounts(tenant, company);
    assert.equal(changed.recordsDeactivated, 2);
    chart = await getChartData(tenant, company);
    assert.equal(chart.accounts.length, 3); assert.equal(chart.accounts.find((a) => a.id === childRow.id)?.sourcePresent, false);
    assert.equal(chart.accounts.find((a) => a.id === childRow.id)?.reportLineId, detail.id, "Missing source must retain reporting mappings.");
    // A historical missing child must not introduce a hierarchy cycle.
    provider([{ ...root, ParentRef: { value: "11" }, SubAccount: true }, inactive]);
    await assert.rejects(() => syncChartOfAccounts(tenant, company), AccountingError);
    provider();
    await syncChartOfAccounts(tenant, company);
    assert.equal((await getChartData(tenant, company)).accounts.find((a) => a.id === childRow.id)?.sourcePresent, true);
    let calls = 0;
    globalThis.fetch = async () => ++calls === 1 ? Response.json({ QueryResponse: { Account: page, startPosition: 1 } }) : Response.json({ Fault: { detail: "PRIVATE-UPSTREAM-ERROR" } }, { status: 500 });
    await assert.rejects(() => syncChartOfAccounts(tenant, company), AccountingError);
    chart = await getChartData(tenant, company);
    assert.equal(chart.accounts.length, 3, "A partial/failed page must never commit a snapshot.");
    assert.equal(chart.latestRun?.status, "failed"); assert.equal(chart.latestRun?.recordsRetrieved, 1000);
    assert.equal(JSON.stringify(chart).includes("PRIVATE-UPSTREAM-ERROR"), false);
    // One forced refresh after 401; no token/realm in the response contract.
    let queryCalls = 0, refreshCalls = 0;
    globalThis.fetch = async (url, init) => {
      if (String(url).includes("/tokens/bearer")) { refreshCalls++; return Response.json({ access_token: "rotated-account-token", refresh_token: "rotated-refresh", expires_in: 3600, x_refresh_token_expires_in: 86400 }); }
      if (++queryCalls === 1) return new Response(null, { status: 401 });
      assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer rotated-account-token");
      return Response.json({ QueryResponse: { Account: source, startPosition: 1 } });
    };
    await syncChartOfAccounts(tenant, company); assert.equal(refreshCalls, 1); assert.equal(queryCalls, 2);
    // Serialize concurrent syncs and retain a sanitized conflict run.
    let entered!: () => void, release!: () => void;
    const waiting = new Promise<void>((r) => { entered = r; }), gate = new Promise<void>((r) => { release = r; });
    globalThis.fetch = async () => { entered(); await gate; return Response.json({ QueryResponse: { Account: source, startPosition: 1 } }); };
    const running = syncChartOfAccounts(tenant, company);
    await waiting;
    await assert.rejects(() => syncChartOfAccounts(tenant, company), AccountingError);
    release(); await running;
    await editReporting(tenant, company, { action: "renameTemplate", name: "Synthetic Custom P&L" });
    assert.equal((await getChartData(tenant, sibling)).template.name, "Synthetic Custom P&L");
    await editReporting(tenant, company, { action: "addSection", name: "Synthetic Custom Section", position: 800 });
    chart = await getChartData(tenant, company);
    const section = chart.template.sections.find((s) => s.name === "Synthetic Custom Section")!;
    await editReporting(tenant, company, { action: "addLine", sectionId: section.id, name: "Synthetic Parent", position: 100, parentLineId: null });
    chart = await getChartData(tenant, company);
    const line = chart.template.lines.find((l) => l.name === "Synthetic Parent")!;
    await editReporting(tenant, company, { action: "addLine", sectionId: section.id, name: "Synthetic Child", position: 200, parentLineId: line.id });
    chart = await getChartData(tenant, company);
    const childLine = chart.template.lines.find((l) => l.name === "Synthetic Child")!;
    await assert.rejects(() => editReporting(tenant, company, { action: "updateLine", id: line.id, name: line.name, position: 100, parentLineId: childLine.id }), AccountingError);
    await assert.rejects(() => editReporting(foreign, foreignCompany, { action: "updateLine", id: line.id, name: "Cross firm", position: 0, parentLineId: null }), AccessError);
    await saveMappings(tenant, company, { accountIds: [parentRow.id, childRow.id], reportLineId: null });
    chart = await getChartData(member, company);
    assert.ok(chart.accounts.every((a) => a.reportLineId === null));
    const serialized = JSON.stringify(chart);
    for (const key of ["realmId", "encryptedAccessToken", "encryptedRefreshToken", "synthetic-access", "rotated-account-token"]) assert.equal(serialized.includes(key), false);
    const [qbo] = await db.select().from(qboConnectionsTable).where(eq(qboConnectionsTable.companyId, company));
    assert.equal(qbo?.lastSuccessfulSyncAt, null, "Account sync must not pretend financial transactions synced.");
    console.info("PASS: pagination, exact decimals, account hierarchy/history, stable identity, idempotency, retained mappings, failures/rollback, 401 refresh, concurrent sync locks, shared templates, bulk/unmap, hierarchy cycle protection and OWNER/ADMIN/MEMBER/tenant controls.");
  } finally {
    globalThis.fetch = originalFetch;
    const ids = [company, sibling, foreignCompany];
    await db.delete(accountMappingsTable).where(inArray(accountMappingsTable.companyId, ids));
    await db.delete(accountSourceEventsTable).where(inArray(accountSourceEventsTable.companyId, ids));
    await db.delete(accountsTable).where(inArray(accountsTable.companyId, ids));
    await db.delete(syncRunsTable).where(inArray(syncRunsTable.companyId, ids));
    await db.delete(companyReportTemplatesTable).where(inArray(companyReportTemplatesTable.companyId, ids));
    const templates = await db.select({ id: reportTemplatesTable.id }).from(reportTemplatesTable).where(inArray(reportTemplatesTable.organizationId, [org, foreignOrg]));
    const templateIds = templates.map((t) => t.id);
    await db.delete(reportLinesTable).where(inArray(reportLinesTable.templateId, templateIds));
    await db.delete(reportSectionsTable).where(inArray(reportSectionsTable.templateId, templateIds));
    await db.delete(reportTemplatesTable).where(inArray(reportTemplatesTable.id, templateIds));
    await db.delete(qboConnectionsTable).where(eq(qboConnectionsTable.companyId, company));
    await db.delete(integrationsTable).where(inArray(integrationsTable.companyId, ids));
    await db.delete(companiesTable).where(inArray(companiesTable.id, ids));
    await db.delete(organizationsTable).where(inArray(organizationsTable.id, [org, foreignOrg]));
    await db.delete(usersTable).where(eq(usersTable.id, user));
    await pool.end();
  }
}
run().catch((error) => { console.error(error); process.exitCode = 1; });