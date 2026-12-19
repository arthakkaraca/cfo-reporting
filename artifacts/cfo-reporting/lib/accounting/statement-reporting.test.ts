import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { db, pool, usersTable, organizationsTable, companiesTable, integrationsTable, accountsTable, accountMappingsTable, balanceSheetAccountMappingsTable, companyBalanceSheetTemplatesTable, reportTemplatesTable, reportSectionsTable, reportLinesTable, companyReportTemplatesTable } from "@workspace/db";
import { getChartData } from "./service";
import { editReporting, saveMappings } from "./reporting";
import { accountStatementType, statementSummary } from "./statement-types";
import { defaultHierarchies } from "./default-hierarchy";
import { AccountingError } from "./errors";
import type { Tenant } from "../access";

async function run() {
  if (process.env.NODE_ENV === "production") throw new Error("Run against development only.");
  const user = randomUUID(), org = randomUUID(), company = randomUUID(), invalidCompany = randomUUID(), coldCompany = randomUUID(), integration = randomUUID(), template = randomUUID(), section = randomUUID(), legacyLine = randomUUID(), customLine = randomUUID();
  const tenant: Tenant = { userId: user, organizationId: org, organizationName: "Synthetic Statement Test", role: "OWNER" };
  const fkViolation = (error: unknown): boolean => {
    const e = error as { code?: string; cause?: unknown };
    return e.code === "23503" || !!(e.cause && fkViolation(e.cause));
  };
  try {
    await db.insert(usersTable).values({ id: user, clerkId: `statement-test-${user}` });
    await db.insert(organizationsTable).values({ id: org, name: tenant.organizationName });
    await db.insert(companiesTable).values({ id: company, organizationId: org, name: "Synthetic 90-Account Company" });
    await db.insert(companiesTable).values({ id: invalidCompany, organizationId: org, name: "Synthetic Type Constraint Company" });
    await db.insert(companiesTable).values({ id: coldCompany, organizationId: org, name: "Synthetic Concurrent Assignment Company" });
    await db.insert(integrationsTable).values({ id: integration, companyId: company, provider: "QUICKBOOKS_ONLINE", name: "Synthetic QBO" });
    const types = ["Income", "Cost of Goods Sold", "Expense", "Other Income", "Other Expense", "Bank", "Accounts Receivable", "Accounts Payable", "Fixed Asset", "Equity"];
    const rows = Array.from({ length: 90 }, (_, index) => ({
      id: randomUUID(), companyId: company, integrationId: integration, qboAccountId: `synthetic-${index}`,
      name: `Synthetic Account ${index}`, accountType: types[index % types.length]!,
      active: index !== 89, sourcePresent: index !== 88, sourceFingerprint: `unchanged-${index}`,
    }));
    await db.insert(accountsTable).values(rows);
    // Simulate an existing legacy template, including a historically allowed Bank→P&L mapping.
    await db.insert(reportTemplatesTable).values({ id: template, organizationId: org, key: "management-pl", name: "Custom Management P&L" });
    await db.insert(reportSectionsTable).values({ id: section, templateId: template, name: "Revenue", position: 0 });
    await db.insert(reportLinesTable).values([
      { id: legacyLine, templateId: template, sectionId: section, name: "Product Sales", kind: "DETAIL", position: 0 },
      { id: customLine, templateId: template, sectionId: section, name: "Keep My Custom Line", kind: "DETAIL", position: 77 },
    ]);
    await db.insert(companyReportTemplatesTable).values({ companyId: company, organizationId: org, templateId: template });
    const income = rows[0]!, bank = rows[5]!;
    await db.insert(accountMappingsTable).values([income, bank].map((account) => ({
      companyId: company, accountId: account.id, templateId: template, reportLineId: legacyLine, mappedByUserId: user,
    })));
    const accountsBefore = await db.select().from(accountsTable).where(eq(accountsTable.companyId, company));
    const mappingsBefore = await db.select().from(accountMappingsTable).where(eq(accountMappingsTable.companyId, company));
    const chart = await getChartData(tenant, company);
    assert.equal(chart.accounts.length, 90);
    assert.equal(chart.template.reportType, "PROFIT_AND_LOSS");
    assert.equal(chart.template.name, "Custom Management P&L");
    assert.equal(chart.template.lines.find((line) => line.id === legacyLine)?.name, "Product Revenue");
    assert.equal(chart.template.lines.find((line) => line.id === customLine)?.position, 77);
    assert.equal(chart.accounts.find((account) => account.id === bank.id)?.reportLineId, legacyLine, "Legacy bank mapping is retained, not silently removed.");
    assert.deepEqual(chart.summary, { eligibleAccounts: 45, unmappedAccounts: 44 });
    for (const definition of defaultHierarchies.PROFIT_AND_LOSS) {
      const target = chart.template.sections.find((candidate) => candidate.name === definition.name)!;
      assert.ok(target);
      for (const name of [...definition.detail ?? [], ...definition.calculated ?? [], ...definition.total ? [definition.total] : []]) {
        assert.ok(chart.template.lines.some((line) => line.sectionId === target.id && line.name === name), `Missing default: ${name}`);
      }
    }
    assert.equal(chart.template.lines.find((line) => line.name === "Gross Profit")?.kind, "CALCULATED");
    assert.equal(chart.template.lines.find((line) => line.name === "Total Revenue")?.kind, "SUBTOTAL");
    assert.deepEqual(await db.select().from(accountsTable).where(eq(accountsTable.companyId, company)), accountsBefore);
    assert.deepEqual(await db.select().from(accountMappingsTable).where(eq(accountMappingsTable.companyId, company)), mappingsBefore);
    const again = await getChartData(tenant, company);
    assert.deepEqual(again.template.lines, chart.template.lines, "Upgrade is idempotent.");
    await editReporting(tenant, company, { action: "updateLine", id: legacyLine, name: "My Renamed Revenue", position: 42, parentLineId: null });
    assert.equal((await getChartData(tenant, company)).template.lines.find((line) => line.id === legacyLine)?.name, "My Renamed Revenue", "Later user edits survive subsequent reads.");

    const balance = await getChartData(tenant, company, "BALANCE_SHEET");
    assert.notEqual(balance.template.id, chart.template.id);
    assert.equal(balance.accounts.length, 90);
    assert.deepEqual(balance.summary, { eligibleAccounts: 45, unmappedAccounts: 45 });
    assert.equal(balance.accounts.find((account) => account.id === income.id)?.reportLineId, null, "P&L mapping does not bleed into Balance Sheet.");
    const bankLine = balance.template.lines.find((line) => line.name === "Cash & Bank")!;
    const rejectMismatch = (e: unknown) => e instanceof AccountingError && e.code === "account_statement_mismatch";
    await assert.rejects(() => saveMappings(tenant, company, { accountIds: [bank.id], reportLineId: legacyLine }), rejectMismatch);
    await assert.rejects(() => saveMappings(tenant, company, { accountIds: [income.id], reportLineId: bankLine.id, reportType: "BALANCE_SHEET" }), rejectMismatch);
    await assert.rejects(() => saveMappings(tenant, company, { accountIds: [income.id, bank.id], reportLineId: legacyLine }), rejectMismatch);
    assert.deepEqual(await db.select().from(accountMappingsTable).where(eq(accountMappingsTable.companyId, company)), mappingsBefore);
    await saveMappings(tenant, company, { accountIds: [bank.id], reportLineId: bankLine.id, reportType: "BALANCE_SHEET" });
    assert.equal((await getChartData(tenant, company)).accounts.find((account) => account.id === bank.id)?.reportLineId, legacyLine);
    assert.equal((await getChartData(tenant, company, "BALANCE_SHEET")).summary.unmappedAccounts, 44);
    await saveMappings(tenant, company, { accountIds: [bank.id], reportLineId: null, reportType: "BALANCE_SHEET" });
    assert.equal((await getChartData(tenant, company)).accounts.find((account) => account.id === bank.id)?.reportLineId, legacyLine, "Unmapping one statement cannot remove another statement's mapping.");
    await saveMappings(tenant, company, { accountIds: [bank.id], reportLineId: null });
    assert.deepEqual((await getChartData(tenant, company)).summary, { eligibleAccounts: 45, unmappedAccounts: 44 });
    await assert.rejects(() => saveMappings({ ...tenant, role: "MEMBER" }, company, { accountIds: [income.id], reportLineId: null }));
    await assert.rejects(() => saveMappings(tenant, company, { accountIds: [income.id], reportLineId: legacyLine, reportType: "INVALID" }));
    assert.equal((await db.select().from(companyReportTemplatesTable).where(eq(companyReportTemplatesTable.companyId, coldCompany))).length, 0);
    const concurrent = await Promise.all(Array.from({ length: 6 }, (_, index) => getChartData(tenant, coldCompany, index % 2 ? "BALANCE_SHEET" : "PROFIT_AND_LOSS")));
    assert.equal(new Set(concurrent.map((result) => result.template.id)).size, 2);
    assert.equal((await db.select().from(companyReportTemplatesTable).where(eq(companyReportTemplatesTable.companyId, coldCompany))).length, 1, "Original Company-only PK enforces one P&L assignment.");
    assert.equal((await db.select().from(companyBalanceSheetTemplatesTable).where(eq(companyBalanceSheetTemplatesTable.companyId, coldCompany))).length, 1, "Additive Company-only PK enforces one Balance Sheet assignment.");
    const pinnedTemplate = randomUUID();
    await db.insert(reportTemplatesTable).values({ id: pinnedTemplate, organizationId: org, key: "pinned-custom-pl", name: "Pinned Custom P&L", defaultsVersion: 1 });
    await db.insert(companyReportTemplatesTable).values({ companyId: invalidCompany, organizationId: org, templateId: pinnedTemplate });
    assert.equal((await getChartData(tenant, invalidCompany)).template.id, pinnedTemplate, "A previously pinned custom template is retained.");
    assert.equal((await db.select().from(companyReportTemplatesTable).where(eq(companyReportTemplatesTable.companyId, invalidCompany))).length, 1, "No second P&L default assignment is added.");
    const uniqueViolation = (error: unknown): boolean => {
      const e = error as { code?: string; cause?: unknown };
      return e.code === "23505" || !!(e.cause && uniqueViolation(e.cause));
    };
    await assert.rejects(() => db.insert(companyReportTemplatesTable).values({ companyId: invalidCompany, organizationId: org, templateId: chart.template.id }), uniqueViolation);
    assert.equal((await getChartData(tenant, invalidCompany)).template.id, pinnedTemplate);
    await db.insert(companyBalanceSheetTemplatesTable).values({ companyId: invalidCompany, organizationId: org, templateId: pinnedTemplate });
    const rejectWrongType = (e: unknown) => e instanceof AccountingError && e.code === "statement_type_conflict";
    await assert.rejects(() => getChartData(tenant, invalidCompany, "BALANCE_SHEET"), rejectWrongType);
    await assert.rejects(() => saveMappings(tenant, invalidCompany, { accountIds: [bank.id], reportLineId: bankLine.id, reportType: "BALANCE_SHEET" }), rejectWrongType);
    await db.delete(companyBalanceSheetTemplatesTable).where(eq(companyBalanceSheetTemplatesTable.companyId, invalidCompany));
    await assert.rejects(() => db.insert(companyBalanceSheetTemplatesTable).values({ companyId: invalidCompany, organizationId: org, templateId: randomUUID() }), fkViolation);
    await assert.rejects(() => db.insert(balanceSheetAccountMappingsTable).values({ companyId: company, accountId: bank.id, templateId: balance.template.id, reportLineId: legacyLine, mappedByUserId: user }), fkViolation);
    await db.delete(companyReportTemplatesTable).where(eq(companyReportTemplatesTable.companyId, invalidCompany));
    await assert.rejects(() => db.insert(companyReportTemplatesTable).values({ companyId: invalidCompany, organizationId: org, templateId: randomUUID() }), fkViolation);
    assert.deepEqual(await db.select().from(accountsTable).where(eq(accountsTable.companyId, company)), accountsBefore, "Every one of the 90 account records is unchanged.");
    for (const type of ["Bank", "Accounts Receivable", "Accounts Payable", "Other Current Assets", "Other Current Liability", "Long Term Liability", "Fixed Asset", "Equity", "Credit Card"]) {
      assert.equal(accountStatementType({ accountType: type, classification: null }), "BALANCE_SHEET");
    }
    assert.equal(accountStatementType({ accountType: "Income", classification: "Asset" }), "PROFIT_AND_LOSS", "Explicit QBO type takes priority.");
    assert.equal(accountStatementType({ accountType: "Unrecognized", classification: null }), "UNKNOWN");
    assert.deepEqual(statementSummary([{ accountType: "Bank", classification: null, reportLineId: null }], "PROFIT_AND_LOSS"), { eligibleAccounts: 0, unmappedAccounts: 0 });
    console.info("PASS: 90 accounts retained, mapping-preserving hierarchy upgrade, defaults/idempotence, statement-aware counts, legacy mapping retention, statement-isolated mapping/unmapping, mismatch/bulk/role validation, concurrent assignment uniqueness, original PK duplicate rejection, pinned templates, wrong-type rejection and additive assignment/mapping foreign keys.");
  } finally {
    await db.delete(balanceSheetAccountMappingsTable).where(eq(balanceSheetAccountMappingsTable.companyId, company));
    await db.delete(accountMappingsTable).where(eq(accountMappingsTable.companyId, company));
    await db.delete(accountsTable).where(eq(accountsTable.companyId, company));
    await db.delete(companyReportTemplatesTable).where(inArray(companyReportTemplatesTable.companyId, [company, invalidCompany, coldCompany]));
    await db.delete(companyBalanceSheetTemplatesTable).where(inArray(companyBalanceSheetTemplatesTable.companyId, [company, invalidCompany, coldCompany]));
    const templates = await db.select({ id: reportTemplatesTable.id }).from(reportTemplatesTable).where(eq(reportTemplatesTable.organizationId, org));
    const ids = templates.map((row) => row.id);
    await db.delete(reportLinesTable).where(inArray(reportLinesTable.templateId, ids));
    await db.delete(reportSectionsTable).where(inArray(reportSectionsTable.templateId, ids));
    await db.delete(reportTemplatesTable).where(inArray(reportTemplatesTable.id, ids));
    await db.delete(integrationsTable).where(eq(integrationsTable.id, integration));
    await db.delete(companiesTable).where(inArray(companiesTable.id, [company, invalidCompany, coldCompany]));
    await db.delete(organizationsTable).where(eq(organizationsTable.id, org));
    await db.delete(usersTable).where(eq(usersTable.id, user));
    await pool.end();
  }
}
run().catch((error) => { console.error(error); process.exitCode = 1; });