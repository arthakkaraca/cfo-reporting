import "server-only";
import { createHash } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db, accountsTable, accountMappingsTable, companyReportTemplatesTable, reportTemplatesTable, reportSectionsTable, reportLinesTable, qboConnectionsTable, integrationsTable, companiesTable, financialReportSnapshotsTable } from "@workspace/db";
import { AccessError, requireCompany, requireConnectionManager, type Tenant } from "../access";
import { getValidAccessToken } from "../qbo/token-store";
import { QboRefreshRevokedError } from "../qbo/oauth";
import { AccountingError } from "../accounting/errors";
import { aggregateFinancials, type Hierarchy } from "./aggregation";
import { completedMonth, reportingPeriods, validateMonth } from "./periods";
import { qboFinancialReader, reportPreferences, parseProfitAndLoss } from "./qbo-reports";
import { periodKeys, type FinancialSnapshot, type FinancialView, type SourceReport } from "./types";

export async function connectionIdentity(tenant: Tenant, companyId: string) {
  await requireCompany(tenant, companyId);
  const [row] = await db.select({ integrationId: integrationsTable.id, realmId: qboConnectionsTable.realmId })
    .from(qboConnectionsTable).innerJoin(integrationsTable, and(eq(integrationsTable.id, qboConnectionsTable.integrationId), eq(integrationsTable.companyId, companyId)))
    .innerJoin(companiesTable, eq(companiesTable.id, integrationsTable.companyId))
    .where(and(
      eq(qboConnectionsTable.companyId, companyId), eq(companiesTable.id, companyId),
      eq(companiesTable.organizationId, tenant.organizationId),
      eq(integrationsTable.provider, "QUICKBOOKS_ONLINE"),
      eq(qboConnectionsTable.provider, "QUICKBOOKS_ONLINE"),
    ));
  return row ? { integrationId: row.integrationId, realmId: row.realmId, sourceIdentity: createHash("sha256").update(row.realmId).digest("hex") } : null;
}
async function readHierarchy(tenant: Tenant, companyId: string): Promise<Hierarchy | null> {
  const [assignment] = await db.select({ id: reportTemplatesTable.id, name: reportTemplatesTable.name, type: reportTemplatesTable.reportType })
    .from(companyReportTemplatesTable).innerJoin(reportTemplatesTable, and(eq(reportTemplatesTable.id, companyReportTemplatesTable.templateId), eq(reportTemplatesTable.organizationId, tenant.organizationId)))
    .where(and(eq(companyReportTemplatesTable.companyId, companyId), eq(companyReportTemplatesTable.organizationId, tenant.organizationId)));
  if (!assignment) return null;
  if (assignment.type !== "PROFIT_AND_LOSS") throw new AccountingError(409, "statement_type_conflict", "The Company's P&L assignment has an incompatible statement type. Existing mappings were not changed.");
  const [sections, lines, mappings] = await Promise.all([
    db.select().from(reportSectionsTable).where(eq(reportSectionsTable.templateId, assignment.id)),
    db.select().from(reportLinesTable).where(eq(reportLinesTable.templateId, assignment.id)),
    db.select({ accountId: accountMappingsTable.accountId, reportLineId: accountMappingsTable.reportLineId }).from(accountMappingsTable)
      .where(and(eq(accountMappingsTable.companyId, companyId), eq(accountMappingsTable.templateId, assignment.id))),
  ]);
  return { name: assignment.name, sections, lines, mappings };
}
export async function getFinancialView(tenant: Tenant, companyId: string, requestedMonth?: string): Promise<FinancialView> {
  const company = await requireCompany(tenant, companyId);
  const month = validateMonth(requestedMonth ?? completedMonth()), identity = await connectionIdentity(tenant, companyId);
  const [stored] = identity ? await db.select().from(financialReportSnapshotsTable).where(and(
    eq(financialReportSnapshotsTable.companyId, companyId), eq(financialReportSnapshotsTable.organizationId, tenant.organizationId),
    eq(financialReportSnapshotsTable.integrationId, identity.integrationId), eq(financialReportSnapshotsTable.sourceIdentity, identity.sourceIdentity),
    eq(financialReportSnapshotsTable.month, month),
  )).orderBy(desc(financialReportSnapshotsTable.fetchedAt), desc(financialReportSnapshotsTable.id)).limit(1) : [];
  const limitations = [
    "Only saved QBO sandbox report actuals are shown. Members never initiate provider refreshes. Snapshots remain readable until an owner/admin refreshes them.",
    "Four QBO report requests are not a single point-in-time export. Each period is reconciled to its own returned native report.",
    "YTD uses the Company's QBO fiscal-year start. The default completed month is determined in UTC.",
    "Management calculations include mapped P&L accounts only and use QBO source categories. Unmapped activity remains in source reconciliation.",
    "EBITDA = mapped operating income + identified operating D&A (QBO subtype or the dedicated Depreciation & Amortization mapping line). This is not a full adjusted-EBITDA calculation.",
    "Percentages are rounded to two decimals using integer arithmetic. Zero revenue shows no percentage. Unsupported custom calculated lines show no value.",
  ];
  if (!stored) return {
    company: { id: company.id, name: company.name }, month, canRefresh: tenant.role !== "MEMBER", connected: !!identity,
    snapshot: null, periods: null, accounts: [], sections: [], unmapped: Object.fromEntries(periodKeys.map(p => [p,{count:0,netAmount:"0",absoluteAmount:"0"}])) as FinancialView["unmapped"],
    reconciliation: null, templateName: null, limitations,
  };
  const snapshot = stored.payload as unknown as FinancialSnapshot;
  if (snapshot.version !== 1 || snapshot.month !== month) throw new AccountingError(409, "unsupported_snapshot", "This snapshot version cannot be displayed. Ask an administrator to refresh it.");
  const [local, hierarchy] = await Promise.all([
    db.select().from(accountsTable).where(and(eq(accountsTable.companyId, companyId), eq(accountsTable.integrationId, identity!.integrationId))),
    readHierarchy(tenant, companyId),
  ]);
  const aggregate = aggregateFinancials(snapshot, local, hierarchy);
  if (!hierarchy) limitations.push("No P&L template is assigned. Configure Reporting Setup; all source activity is retained as unmapped.");
  return {
    company: { id: company.id, name: company.name }, month, canRefresh: tenant.role !== "MEMBER", connected: true,
    snapshot: { id: stored.id, fetchedAt: stored.fetchedAt.toISOString(), basis: snapshot.basis, currency: snapshot.reports.current.currency, fiscalYearStartMonth: snapshot.fiscalYearStartMonth },
    periods: Object.fromEntries(periodKeys.map(p => [p,snapshot.reports[p].period])) as FinancialView["periods"],
    templateName: hierarchy?.name ?? null, limitations, ...aggregate,
  };
}
const refreshInput = z.object({ month: z.string() }).strict();
export async function refreshFinancials(tenant: Tenant, companyId: string, input: unknown): Promise<FinancialView> {
  requireConnectionManager(tenant);
  await requireCompany(tenant, companyId);
  const parsed = refreshInput.safeParse(input);
  if (!parsed.success) throw new AccountingError(400, "invalid_financial_request", "Select a reporting month. Other reporting or identity overrides are not accepted.");
  const month = validateMonth(parsed.data.month);
  const identity = await connectionIdentity(tenant, companyId);
  if (!identity) throw new AccountingError(409, "qbo_not_connected", "Connect this Company's QuickBooks sandbox before refreshing financial actuals.");
  try {
    await db.transaction(async tx => {
      const lock = await tx.execute<{ acquired: boolean }>(sql`select pg_try_advisory_xact_lock(hashtextextended(${"financial-actuals:" + companyId}, 0)) as acquired`);
      if (!lock.rows[0]?.acquired) throw new AccountingError(409, "financial_refresh_in_progress", "A financial refresh is already running for this Company.");
      const read = await qboFinancialReader(identity.realmId, rejected => getValidAccessToken(tenant, companyId, rejected));
      const preferences = reportPreferences(await read("preferences"));
      const ranges = reportingPeriods(month, preferences.fiscalYearStartMonth);
      const reports = {} as Record<typeof periodKeys[number], SourceReport>;
      const deadline = Date.now() + 110_000;
      for (const period of periodKeys) {
        if (Date.now() > deadline) throw new AccountingError(503, "financial_refresh_timeout", "The financial refresh exceeded its time limit. The last saved actuals were preserved.");
        const dates = ranges[period];
        reports[period] = parseProfitAndLoss(await read("reports/ProfitAndLoss", { start_date: dates.start, end_date: dates.end, accounting_method: preferences.basis, summarize_column_by: "Total" }), dates, preferences.basis);
        if (reports[period].currency !== reports.current.currency) throw new AccountingError(502, "financial_currency_mismatch", "QuickBooks returned inconsistent currencies. The last saved actuals were preserved.");
      }
      // A reconnect may happen during report retrieval. Never associate old
      // realm activity with a newly connected company identity.
      const [currentIdentity] = await tx.select({ realmId: qboConnectionsTable.realmId, integrationId: qboConnectionsTable.integrationId })
        .from(qboConnectionsTable).where(eq(qboConnectionsTable.companyId, companyId)).for("update");
      if (!currentIdentity || currentIdentity.realmId !== identity.realmId || currentIdentity.integrationId !== identity.integrationId) {
        throw new AccountingError(409, "financial_connection_changed", "The QuickBooks connection changed during refresh. Retry; no actuals were saved.");
      }
      const payload: FinancialSnapshot = { version: 1, month, ...preferences, reports };
      await tx.insert(financialReportSnapshotsTable).values({
        companyId, organizationId: tenant.organizationId, integrationId: identity.integrationId, sourceIdentity: identity.sourceIdentity,
        month, initiatedByUserId: tenant.userId, payload: payload as unknown as Record<string, unknown>,
      });
    });
  } catch (error) {
    if (error instanceof AccountingError || error instanceof AccessError) throw error;
    if (error instanceof QboRefreshRevokedError) throw new AccountingError(409, "qbo_reconnect_required", "QuickBooks authorization expired. Reconnect this Company; saved actuals were preserved.");
    throw new AccountingError(502, "financial_refresh_failed", "Financial actuals could not be refreshed. The last saved actuals were preserved.");
  }
  return getFinancialView(tenant, companyId, month);
}