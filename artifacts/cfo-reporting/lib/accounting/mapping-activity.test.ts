import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import {
  db, pool, organizationsTable, usersTable, companiesTable, integrationsTable, qboConnectionsTable,
  accountsTable, accountMappingsTable, companyReportTemplatesTable, companyBalanceSheetTemplatesTable,
  balanceSheetAccountMappingsTable, reportTemplatesTable, reportSectionsTable, reportLinesTable, financialReportSnapshotsTable,
} from "@workspace/db";
import { type Tenant } from "../access";
import { getChartData } from "./service";
import { saveMappings } from "./reporting";
import { saveConnection } from "../qbo/token-store";
import { getFinancialView } from "../financial/service";
import { reportingPeriods } from "../financial/periods";
import { periodKeys, type FinancialSnapshot } from "../financial/types";
import { activityMoney, buildMappingActivity, compareActivity, hasActivity, matchesMappingView, validMappingSnapshot } from "./mapping-activity";

function snapshot(month = "2026-09"): FinancialSnapshot {
  const ranges = reportingPeriods(month, 7);
  return {
    version: 1, month, basis: "Accrual", fiscalYearStartMonth: 7,
    reports: Object.fromEntries(periodKeys.map(p => [p, {
      period: ranges[p], basis: "Accrual", currency: "USD", generatedAt: "2026-10-01T12:00:00Z",
      noReportData: false, netIncome: "426.00000003", totals: {},
      accounts: [
        { qboAccountId: "advertising", name: "Advertising", category: "Expenses", amount: "50" },
        { qboAccountId: "negative", name: "Negative income", category: "Income", amount: "-500" },
        { qboAccountId: "precise-a", name: "Same name", category: "Income", amount: "12.00000001" },
        { qboAccountId: "precise-b", name: "Same name", category: "Income", amount: "12.00000002" },
        { qboAccountId: "zero", name: "Zero", category: "Expenses", amount: "0" },
        { qboAccountId: "income", name: "Revenue", category: "Income", amount: "952" },
      ],
    }])) as FinancialSnapshot["reports"],
  };
}

async function run() {
  if (process.env.NODE_ENV === "production") throw new Error("Development-only synthetic mapping regression.");
  const org = randomUUID(), foreignOrg = randomUUID(), user = randomUUID(), company = randomUUID(), sibling = randomUUID();
  const tenant: Tenant = { userId: user, organizationId: org, organizationName: "Synthetic mapping firm", role: "OWNER" };
  const originalFetch = globalThis.fetch;
  let providerCalls = 0;
  process.env.QBO_TOKEN_ENCRYPTION_KEY = randomBytes(32).toString("hex");
  const realm = `synthetic-mapping-${randomUUID()}`;
  try {
    const source = snapshot();
    assert.ok(validMappingSnapshot(source, source.month));
    assert.equal(validMappingSnapshot({ ...source, version: 2 }, source.month), null);
    assert.equal(validMappingSnapshot({ ...source, month: "9999-09" }, "9999-09"), null, "Unsupported dates are skipped, not page errors.");
    const bad = structuredClone(source); bad.reports.ytd.accounts.push(bad.reports.ytd.accounts[0]!);
    assert.equal(validMappingSnapshot(bad, bad.month), null, "Duplicate source IDs are not valid.");
    const badPeriod = structuredClone(source); badPeriod.reports.ytd.period.start = "2026-01-01";
    assert.equal(validMappingSnapshot(badPeriod, badPeriod.month), null, "Fiscal YTD must match the saved fiscal year.");
    assert.equal(hasActivity(null), false); assert.equal(hasActivity("0.00"), false); assert.equal(hasActivity("-0"), false);
    assert.equal(hasActivity("-0.00000001"), true);
    assert.equal(activityMoney(null), "Unavailable"); assert.equal(activityMoney("0"), "$0.00");
    assert.equal(activityMoney("-500"), "-$500.00"); assert.equal(activityMoney("12.00000001"), "$12.00");
    assert.equal(activityMoney("-0.00000001"), "-<$0.01");
    assert.ok(compareActivity("12.00000002", "12.00000001") < 0, "Sort uses exact decimals, not Number.");
    assert.ok(compareActivity("-500", "50") < 0); assert.ok(compareActivity(null, "0") > 0);

    await db.insert(organizationsTable).values([{ id: org, name: "Synthetic mapping firm" }, { id: foreignOrg, name: "Synthetic foreign" }]);
    await db.insert(usersTable).values({ id: user, clerkId: `synthetic-mapping-${user}` });
    await db.insert(companiesTable).values([{ id: company, organizationId: org, name: "Synthetic mapping business" }, { id: sibling, organizationId: org, name: "Synthetic sibling" }]);
    await saveConnection(tenant, company, realm, async () => ({
      companyName: "Synthetic mapping business", tokens: { accessToken: "synthetic-access", refreshToken: "synthetic-refresh", accessTokenExpiresAt: Date.now() + 3600_000, refreshTokenExpiresAt: Date.now() + 86400_000 },
    }));
    const [connection] = await db.select().from(qboConnectionsTable).where(eq(qboConnectionsTable.companyId, company));
    const initial = await getChartData(tenant, company);
    const marketing = initial.template.lines.find(l => l.name === "Sales & Marketing")!;
    const revenue = initial.template.lines.find(l => l.name === "Product Revenue")!;
    assert.ok(marketing); assert.ok(revenue);
    const sourceIds = ["advertising", "negative", "precise-a", "precise-b", "zero", "income", "omitted", "bank"];
    const localIds = Object.fromEntries(sourceIds.map(id => [id, randomUUID()]));
    await db.insert(accountsTable).values(sourceIds.map(id => ({
      id: localIds[id]!, companyId: company, integrationId: connection!.integrationId, qboAccountId: id,
      name: id === "advertising" ? "Advertising" : id, sourceSyncToken: "0", sourceFingerprint: `synthetic-${id}`,
      accountType: id === "bank" ? "Bank" : id === "advertising" || id === "zero" ? "Expense" : "Income",
      active: true, sourcePresent: true, currentBalance: id === "zero" ? "9000" : "0",
    })));
    await saveMappings(tenant, company, { accountIds: [localIds.advertising!, localIds.income!], reportLineId: marketing.id });
    await saveMappings(tenant, company, { accountIds: [localIds.income!], reportLineId: revenue.id });
    const beforeAccounts = await db.select().from(accountsTable).where(eq(accountsTable.companyId, company));
    const beforeMappings = await db.select().from(accountMappingsTable).where(eq(accountMappingsTable.companyId, company));
    globalThis.fetch = async () => { providerCalls++; throw new Error("Mapping must not call QBO."); };
    const empty = await getChartData(tenant, company, "PROFIT_AND_LOSS", true);
    assert.equal(empty.activity!.snapshot, null);
    assert.equal(empty.activity!.summary.withActivity, null);
    assert.equal(empty.activity!.summary.unmappedAbsoluteAmount, null);
    assert.equal(empty.activity!.amounts[localIds.zero!], null, "Unavailable is not zero.");
    const sourceIdentity = createHash("sha256").update(realm).digest("hex");
    const insert = (payload: Record<string, unknown>, month: string, fetchedAt: string, identity = sourceIdentity) =>
      db.insert(financialReportSnapshotsTable).values({
        companyId: company, organizationId: org, integrationId: connection!.integrationId, sourceIdentity: identity,
        month, payload, fetchedAt: new Date(fetchedAt), initiatedByUserId: user,
      });
    await insert(snapshot("2026-08") as unknown as Record<string, unknown>, "2026-08", "2026-10-01T12:00:00Z");
    await insert(source as unknown as Record<string, unknown>, source.month, "2026-10-02T12:00:00Z");
    await insert({ ...source, month: "2026-10", version: 2 }, "2026-10", "2026-10-03T12:00:00Z");
    await insert(source as unknown as Record<string, unknown>, source.month, "2026-10-04T12:00:00Z", "another-realm");
    const chart = await getChartData(tenant, company, "PROFIT_AND_LOSS", true);
    const activity = chart.activity!;
    assert.equal(activity.snapshot!.month, "2026-09"); assert.equal(activity.snapshot!.start, "2026-07-01");
    assert.equal(activity.skippedSnapshots, 1, "Use latest valid snapshot, excluding a different realm.");
    assert.deepEqual(activity.summary, {
      accounts: 7, withActivity: 5, mappedWithActivity: 2, unmappedWithActivity: 3,
      unmappedAbsoluteAmount: "524.00000003", unavailableAccounts: 0,
    });
    assert.equal(activity.amounts[localIds.zero!], "0", "QBO currentBalance cannot substitute for P&L activity.");
    assert.equal(activity.amounts[localIds.omitted!], "0", "Absent IDs in a valid report match P&L's zero treatment.");
    assert.equal(activity.amounts[localIds.bank!], undefined, "No Balance Sheet activity.");
    const filtered = chart.accounts.filter(a => matchesMappingView(a, activity.amounts[a.id], "unmappedActivity") && activity.amounts[a.id] !== undefined)
      .sort((a, b) => compareActivity(activity.amounts[a.id], activity.amounts[b.id]));
    assert.deepEqual(filtered.map(a => a.qboAccountId), ["negative", "precise-b", "precise-a"]);
    assert.ok(!matchesMappingView({ reportLineId: null }, "0", "allActivity"));
    assert.ok(matchesMappingView({ reportLineId: null }, null, "unmapped"));
    assert.ok(matchesMappingView({ reportLineId: marketing.id }, "0", "all"));
    assert.deepEqual(await db.select().from(accountMappingsTable).where(eq(accountMappingsTable.companyId, company)), beforeMappings, "Viewing preserves existing mappings.");
    let financial = await getFinancialView(tenant, company, source.month);
    for (const a of financial.accounts) assert.equal(activity.amounts[a.accountId!], a.values.ytd, "YTD exactly matches Management P&L source data.");
    const originalSnapshots = await db.select().from(financialReportSnapshotsTable).where(eq(financialReportSnapshotsTable.companyId, company));
    await saveMappings({ ...tenant, role: "ADMIN" }, company, { accountIds: [localIds.negative!], reportLineId: revenue.id });
    const updated = await getChartData(tenant, company, "PROFIT_AND_LOSS", true);
    assert.equal(updated.activity!.summary.unmappedWithActivity, 2);
    assert.equal(updated.activity!.summary.unmappedAbsoluteAmount, "24.00000003");
    financial = await getFinancialView(tenant, company, source.month);
    assert.equal(financial.accounts.find(a => a.accountId === localIds.negative)!.reportLineId, revenue.id);
    assert.equal(financial.sections.flatMap(s => s.rows).find(l => l.id === revenue.id)!.values.ytd, "452", "Mapping flows into Management P&L without refresh.");
    assert.equal(updated.accounts.find(a => a.id === localIds.advertising)!.reportLineId, marketing.id, "Advertising mapping remains intact.");
    assert.deepEqual(await db.select().from(accountsTable).where(eq(accountsTable.companyId, company)), beforeAccounts, "No QBO account records changed.");
    assert.deepEqual(await db.select().from(financialReportSnapshotsTable).where(eq(financialReportSnapshotsTable.companyId, company)), originalSnapshots, "No financial refresh or snapshot modification.");
    const member = await getChartData({ ...tenant, role: "MEMBER" }, company, "PROFIT_AND_LOSS", true);
    assert.equal(member.canManage, false); assert.deepEqual(member.activity, updated.activity);
    await assert.rejects(() => saveMappings({ ...tenant, role: "MEMBER" }, company, { accountIds: [localIds.negative!], reportLineId: null }));
    await assert.rejects(() => getChartData({ ...tenant, organizationId: foreignOrg }, company, "PROFIT_AND_LOSS", true));
    await assert.rejects(() => saveMappings(tenant, sibling, { accountIds: [localIds.negative!], reportLineId: revenue.id }));
    assert.equal((await getChartData(tenant, sibling, "PROFIT_AND_LOSS", true)).activity!.snapshot, null);
    assert.equal((await getChartData(tenant, company, "BALANCE_SHEET", true)).activity, null);
    const disconnected = buildMappingActivity([{ id: "a", qboAccountId: "negative", accountType: "Income", classification: null, reportLineId: null, integrationId: "old" }],
      "current", { snapshot: source, fetchedAt: "2026-10-02T12:00:00Z" });
    assert.equal(disconnected.amounts.a, null, "Same source ID in another integration cannot inherit activity.");
    const noData = structuredClone(source);
    for (const p of periodKeys) { noData.reports[p].accounts = []; noData.reports[p].noReportData = true; noData.reports[p].netIncome = null; }
    assert.ok(validMappingSnapshot(noData, noData.month));
    assert.equal(buildMappingActivity([{ id: "a", qboAccountId: "negative", accountType: "Income", classification: null, reportLineId: null, integrationId: "current" }],
      "current", { snapshot: noData, fetchedAt: "2026-10-02T12:00:00Z" }).amounts.a, "0");
    assert.equal(providerCalls, 0, "Viewing, filtering, mapping and returning to P&L make no provider calls.");
    console.log("PASS Account Mapping v2: snapshot validity, YTD parity, exact activity sorting, mapping preservation/P&L flow, no QBO calls, statement/Company/Organization/role isolation.");
  } finally {
    globalThis.fetch = originalFetch;
    await db.delete(financialReportSnapshotsTable).where(inArray(financialReportSnapshotsTable.companyId, [company, sibling]));
    await db.delete(balanceSheetAccountMappingsTable).where(inArray(balanceSheetAccountMappingsTable.companyId, [company, sibling]));
    await db.delete(accountMappingsTable).where(inArray(accountMappingsTable.companyId, [company, sibling]));
    await db.delete(accountsTable).where(inArray(accountsTable.companyId, [company, sibling]));
    await db.delete(companyBalanceSheetTemplatesTable).where(inArray(companyBalanceSheetTemplatesTable.companyId, [company, sibling]));
    await db.delete(companyReportTemplatesTable).where(inArray(companyReportTemplatesTable.companyId, [company, sibling]));
    const templates = await db.select({ id: reportTemplatesTable.id }).from(reportTemplatesTable).where(eq(reportTemplatesTable.organizationId, org));
    if (templates.length) {
      await db.delete(reportLinesTable).where(inArray(reportLinesTable.templateId, templates.map(t => t.id)));
      await db.delete(reportSectionsTable).where(inArray(reportSectionsTable.templateId, templates.map(t => t.id)));
    }
    await db.delete(reportTemplatesTable).where(eq(reportTemplatesTable.organizationId, org));
    await db.delete(qboConnectionsTable).where(inArray(qboConnectionsTable.companyId, [company, sibling]));
    await db.delete(integrationsTable).where(inArray(integrationsTable.companyId, [company, sibling]));
    await db.delete(companiesTable).where(inArray(companiesTable.id, [company, sibling]));
    await db.delete(usersTable).where(eq(usersTable.id, user));
    await db.delete(organizationsTable).where(inArray(organizationsTable.id, [org, foreignOrg]));
    await pool.end();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });