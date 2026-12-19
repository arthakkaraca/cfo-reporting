import "server-only";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db, accountsTable } from "@workspace/db";
import { AccessError, requireCompany, requireConnectionManager, type Tenant } from "../access";
import { AccountingError } from "../accounting/errors";
import { getValidAccessToken } from "../qbo/token-store";
import { QboRefreshRevokedError } from "../qbo/oauth";
import { qboEnvironment } from "../qbo/config";
import { decryptToken } from "../qbo/encryption";
import { connectionIdentity, readHierarchy } from "../financial/service";
import { aggregateFinancials } from "../financial/aggregation";
import { completedMonth, reportingPeriods, validateMonth } from "../financial/periods";
import { parseProfitAndLoss, qboFinancialReader, reportPreferences } from "../financial/qbo-reports";
import { periodKeys, type AccountingBasis, type FinancialSnapshot, type PeriodKey, type SourceReport } from "../financial/types";
import { columnFor, compareReports, flattenReport, groupTotal, totalColumn, ReportShapeError, type ReportTable } from "./qbo-table";
import { computeKpis, type PeriodTotals } from "./kpis";
import { buildTabs, type PackData } from "./layout";
import { computeTrend, trailingMonths } from "../portal/trend";
import type { DashboardPayload } from "../portal/types";
import { createFolder, createSpreadsheet, folderUsable, googleAccessToken, GoogleError, replaceSpreadsheet } from "./google";
import { findPreviousSheet, finishRun, saveSnapshot, getCompanyFolder, getGoogleConnection, listRuns, saveCompanyFolder, setRootFolder, startRun, type PackRun } from "./store";

/** Runs at most `n` calls of `fn` at once. */
export function limited<A extends unknown[], R>(n: number, fn: (...args: A) => Promise<R>) {
  let active = 0; const queue: (() => void)[] = [];
  return async (...args: A): Promise<R> => {
    if (active >= n) await new Promise<void>(resolve => queue.push(resolve)); // slot handed over by a finishing call
    else active++;
    try { return await fn(...args); }
    finally { const next = queue.shift(); if (next) next(); else active--; }
  };
}
function reportLabel(resource: string, p: Record<string, string>): string {
  const name = resource.replace("reports/", "").replace(/([a-z])([A-Z])/g, "$1 $2");
  const when = p.report_date ?? (p.start_date && p.end_date ? `${p.start_date} to ${p.end_date}` : p.end_date);
  return when ? `${name} (${when})` : name;
}

/** QuickBooks report reader shared by report packs and FP&A: at most 4 requests at once, refused requests retried. */
export async function createQboReader(tenant: Tenant, companyId: string, realmId: string) {
  const rawRead = await qboFinancialReader(realmId, rejected => getValidAccessToken(tenant, companyId, rejected));
  // QuickBooks allows about 10 concurrent requests per company and throttles bursts.
  return limited(4, async (resource: Parameters<typeof rawRead>[0], parameters: Record<string, string> = {}) => {
    for (let attempt = 0; ; attempt++) {
      try { return await rawRead(resource, parameters); }
      catch (e) {
        if (!(e instanceof AccountingError) || e.code !== "financial_provider_unavailable") throw e;
        if (attempt >= 2) throw new AccountingError(e.status, "pack_report_unavailable",
          `QuickBooks did not return the ${reportLabel(resource, parameters)} report after 3 tries. Wait a minute and try again.`);
        await new Promise(r => setTimeout(r, 1500 * (attempt + 1)));
      }
    }
  });
}

/** Google access token plus this company's Drive folder (created or recreated as needed). */
export async function googleForCompany(tenant: Tenant, company: { id: string; name: string }) {
  const google = await getGoogleConnection(tenant.organizationId);
  if (!google) throw new AccountingError(409, "google_not_connected", "Connect Google Drive first (Reporting → Report Packs).");
  const token = await googleAccessToken(decryptToken(google.encryptedRefreshToken, googleTokenScope(tenant.organizationId)));
  let root = google.rootFolderId;
  if (!root || !(await folderUsable(token, root))) { root = await createFolder(token, "CFO Reporting"); await setRootFolder(tenant.organizationId, root); }
  let folder = await getCompanyFolder(tenant.organizationId, company.id);
  if (!folder || !(await folderUsable(token, folder))) { folder = await createFolder(token, company.name, root); await saveCompanyFolder(tenant.organizationId, company.id, folder); }
  return { token, folder };
}

export const googleTokenScope = (organizationId: string) => `google:${organizationId}`;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthLabel = (month: string) => `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
const dateLabel = (iso: string) => `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}, ${iso.slice(0, 4)}`;

export type PackView = {
  company: { id: string; name: string }; canGenerate: boolean; qboConnected: boolean; qboEnvironment: "production" | "sandbox";
  google: { connected: boolean; email: string | null }; defaultMonth: string; runs: PackRun[];
};

export async function getPackView(tenant: Tenant, companyId: string): Promise<PackView> {
  const company = await requireCompany(tenant, companyId);
  const [identity, google, runs] = await Promise.all([
    connectionIdentity(tenant, companyId), getGoogleConnection(tenant.organizationId), listRuns(tenant.organizationId, companyId),
  ]);
  return {
    company: { id: company.id, name: company.name }, canGenerate: tenant.role !== "MEMBER", qboConnected: !!identity,
    qboEnvironment: qboEnvironment(), google: { connected: !!google, email: google?.email ?? null }, defaultMonth: completedMonth(), runs,
  };
}

const input = z.object({ month: z.string(), basis: z.enum(["Cash", "Accrual", "Company"]).default("Company"), replaceExisting: z.boolean().default(true) }).strict();

/** Native QBO section totals used for KPIs; works for any P&L layout. */
function totalsOf(table: ReportTable): PeriodTotals {
  const col = totalColumn(table), out: PeriodTotals = {};
  for (const g of ["Income", "COGS", "GrossProfit", "Expenses", "NetOperatingIncome", "OtherIncome", "OtherExpenses", "NetOtherIncome", "NetIncome"]) {
    const v = groupTotal(table, g, col);
    if (v !== null) out[g] = String(v);
  }
  if (table.noData) for (const g of ["Income", "NetIncome"]) out[g] ??= "0";
  return out;
}

export async function generatePack(tenant: Tenant, companyId: string, raw: unknown): Promise<PackView> {
  requireConnectionManager(tenant);
  const company = await requireCompany(tenant, companyId);
  const parsed = input.safeParse(raw);
  if (!parsed.success) throw new AccountingError(400, "invalid_pack_request", "Choose a reporting month and accounting basis.");
  const month = validateMonth(parsed.data.month);
  const identity = await connectionIdentity(tenant, companyId);
  if (!identity) throw new AccountingError(409, "qbo_not_connected", "Connect this company to QuickBooks before generating reports.");
  const google = await getGoogleConnection(tenant.organizationId);
  if (!google) throw new AccountingError(409, "google_not_connected", "Connect Google Drive before generating reports.");

  const runId = await startRun(tenant.organizationId, companyId, tenant.userId, month, parsed.data.basis);
  if (!runId) throw new AccountingError(409, "pack_in_progress", "A report pack is already being generated for this company. Wait for it to finish.");
  try {
    const read = await createQboReader(tenant, companyId, identity.realmId);
    const preferences = reportPreferences(await read("preferences"));
    const basis: AccountingBasis = parsed.data.basis === "Company" ? preferences.basis : parsed.data.basis;
    const periods = reportingPeriods(month, preferences.fiscalYearStartMonth);
    const pl = (start: string, end: string, extra: Record<string, string> = {}) =>
      read("reports/ProfitAndLoss", { start_date: start, end_date: end, accounting_method: basis, summarize_column_by: "Total", ...extra });

    const lastYear = (iso: string) => `${Number(iso.slice(0, 4)) - 1}${iso.slice(4)}`;
    const ytdPrior = { start: lastYear(periods.ytd.start), end: periods.priorYear.end }; // same dates, one year earlier
    const bs = (extra: Record<string, string>) => read("reports/BalanceSheet", { accounting_method: basis, ...extra });
    const trailing = trailingMonths(month);
    const trendStart = trailing[0]!.start;
    const [plRaw, plByMonthRaw, plYtdPriorRaw, bsByMonthRaw, bsCurRaw, bsPriorRaw, cfRaw, arRaw, apRaw, plTrendRaw, bsTrendRaw] = await Promise.all([
      Promise.all(periodKeys.map(p => pl(periods[p].start, periods[p].end))),
      pl(periods.ytd.start, periods.current.end, { summarize_column_by: "Month" }),
      pl(ytdPrior.start, ytdPrior.end),
      bs({ start_date: periods.ytd.start, end_date: periods.current.end, summarize_column_by: "Month" }),
      bs({ start_date: periods.current.end, end_date: periods.current.end, summarize_column_by: "Total" }),
      bs({ start_date: periods.priorYear.end, end_date: periods.priorYear.end, summarize_column_by: "Total" }),
      read("reports/CashFlow", { start_date: periods.ytd.start, end_date: periods.current.end, summarize_column_by: "Month" }),
      read("reports/AgedReceivables", { report_date: periods.current.end }),
      read("reports/AgedPayables", { report_date: periods.current.end }),
      pl(trendStart, periods.current.end, { summarize_column_by: "Month" }),
      bs({ start_date: trendStart, end_date: periods.current.end, summarize_column_by: "Month" }),
    ]);
    const trend = computeTrend(month, flattenReport(plTrendRaw, "ProfitAndLoss"), flattenReport(bsTrendRaw, "BalanceSheet"));
    const plTables = Object.fromEntries(periodKeys.map((p, i) => [p, flattenReport(plRaw[i], "ProfitAndLoss")])) as Record<PeriodKey, ReportTable>;
    const plByMonth = flattenReport(plByMonthRaw, "ProfitAndLoss");
    const ytdLabel = (from: string, to: string) => `${dateLabel(from)} – ${dateLabel(to)}`;
    const plYtdCompare = compareReports(plRaw[3], plYtdPriorRaw, "ProfitAndLoss",
      { current: ytdLabel(periods.ytd.start, periods.current.end), prior: ytdLabel(ytdPrior.start, ytdPrior.end) });
    const balanceSheet = flattenReport(bsByMonthRaw, "BalanceSheet");
    const bsCompare = compareReports(bsCurRaw, bsPriorRaw, "BalanceSheet",
      { current: dateLabel(periods.current.end), prior: dateLabel(periods.priorYear.end) });
    const cashFlow = flattenReport(cfRaw, "CashFlow");
    const ar = flattenReport(arRaw, "AgedReceivables");
    const ap = flattenReport(apRaw, "AgedPayables");
    // Budget vs Actual only when QuickBooks has a budget covering this fiscal year.
    let budget: ReportTable | null = null;
    try {
      const b = flattenReport(await read("reports/BudgetVsActuals", { start_date: periods.ytd.start, end_date: periods.current.end, accounting_method: basis }), "BudgetVsActuals");
      if (!b.noData && b.columns.length > 1 && b.rows.some(r => r.kind === "data")) budget = b;
    } catch { budget = null; }
    const warnings: string[] = [];
    if (!budget) warnings.push("No QuickBooks budget was found for this fiscal year, so the Budget vs Actual tab is omitted.");

    // Management P&L uses the company's account mapping (Reporting Setup).
    let management: PackData["management"] = null, ebitda: { current: number | null; ytd: number | null } | null = null;
    let reconciliation: PackData["reconciliation"] = [], unmappedAccounts: PackData["unmappedAccounts"] = [];
    const hierarchy = await readHierarchy(tenant, companyId);
    if (!hierarchy) warnings.push("No Management P&L template is assigned to this company, so the Management P&L tab is omitted. Set it up under Reporting Setup / Account Mapping.");
    else {
      try {
        const reports = Object.fromEntries(periodKeys.map((p, i) => [p, parseProfitAndLoss(plRaw[i], periods[p], basis)])) as Record<PeriodKey, SourceReport>;
        const snapshot: FinancialSnapshot = { version: 1, month, basis, fiscalYearStartMonth: preferences.fiscalYearStartMonth, reports };
        const local = await db.select().from(accountsTable).where(and(eq(accountsTable.companyId, companyId), eq(accountsTable.integrationId, identity.integrationId)));
        const result = aggregateFinancials(snapshot, local, hierarchy);
        management = { templateName: hierarchy.name, sections: result.sections };
        const labels: Record<PeriodKey, string> = { current: monthLabel(month), priorMonth: "Prior month", priorYear: "Same month last year", ytd: "Fiscal YTD" };
        reconciliation = periodKeys.map(p => ({ period: labels[p], qboNetIncome: result.reconciliation[p].qboNetIncome,
          mappedNetIncome: result.reconciliation[p].mappedNetIncome, unmappedNetIncome: result.reconciliation[p].unmappedNetIncome,
          reconciled: result.reconciliation[p].reconciled && Number(result.reconciliation[p].unmappedNetIncome) === 0 }));
        unmappedAccounts = result.accounts.filter(a => !a.reportLineId && (Number(a.values.current) !== 0 || Number(a.values.ytd) !== 0))
          .map(a => ({ name: a.name, current: a.values.current, ytd: a.values.ytd }));
        if (unmappedAccounts.length) warnings.push(`${unmappedAccounts.length} account(s) with activity are not mapped to the Management P&L. See the Notes tab.`);
        const row = result.sections.flatMap(s => s.rows).find(r => !r.percentage && r.name.toLowerCase().replace(/[^a-z]/g, "") === "ebitda");
        if (row) ebitda = { current: row.values.current === null ? null : Number(row.values.current), ytd: row.values.ytd === null ? null : Number(row.values.ytd) };
      } catch (e) {
        if (!(e instanceof AccountingError)) throw e;
        warnings.push(`Management P&L could not be built (${e.message}) The QuickBooks reports in this pack are unaffected.`);
      }
    }
    const cur = columnFor(balanceSheet, periods.current.end);
    const assets = groupTotal(balanceSheet, "TotalAssets", cur), liabEq = groupTotal(balanceSheet, "TotalLiabilitiesAndEquity", cur);
    if (assets !== null && liabEq !== null && Math.abs(assets - liabEq) > 0.005) warnings.push("The Balance Sheet does not balance in QuickBooks for this month-end. Review before sending.");

    const kpis = computeKpis({
      monthEnd: periods.current.end, priorMonthEnd: periods.priorMonth.end,
      current: totalsOf(plTables.current), priorMonth: totalsOf(plTables.priorMonth), priorYear: totalsOf(plTables.priorYear), ytd: totalsOf(plTables.ytd),
      balanceSheet, ar, ap, ebitda,
    });
    const data: PackData = {
      companyName: company.name, month, monthLabel: monthLabel(month), basis, currency: plTables.current.currency ?? "USD",
      generatedAt: new Date().toISOString().replace("T", " ").slice(0, 16) + " UTC",
      fiscalYearLabel: `Starts in ${MONTHS[preferences.fiscalYearStartMonth - 1]}`,
      kpis, management, plByMonth, plYtdCompare, bsByMonth: balanceSheet, bsCompare, cashFlow, ar, ap, budget, reconciliation, unmappedAccounts, warnings,
    };
    const tabs = buildTabs(data, {
      ytdPeriod: ytdLabel(periods.ytd.start, periods.current.end),
      ytdCompare: `${ytdLabel(periods.ytd.start, periods.current.end)} compared with ${ytdLabel(ytdPrior.start, ytdPrior.end)}`,
      bsMonths: `Month-ends from ${dateLabel(new Date(Date.UTC(Number(periods.ytd.start.slice(0, 4)), Number(periods.ytd.start.slice(5, 7)), 0)).toISOString().slice(0, 10))} to ${dateLabel(periods.current.end)}`,
      bsCompare: `As of ${dateLabel(periods.current.end)} compared with ${dateLabel(periods.priorYear.end)}`,
      asOf: `As of ${dateLabel(periods.current.end)}`,
    });

    const { token, folder } = await googleForCompany(tenant, company);
    // Same company, month and basis choice: update the earlier Sheet in place so shared links keep working.
    const previous = parsed.data.replaceExisting ? await findPreviousSheet(tenant.organizationId, companyId, month, parsed.data.basis) : null;
    const sheet = (previous ? await replaceSpreadsheet(token, previous, tabs) : null)
      ?? await createSpreadsheet(token, folder, `${company.name} - Financial Pack - ${month} (${basis})`, tabs);
    const payload: DashboardPayload = {
      version: 1, companyName: company.name, month, monthLabel: data.monthLabel, basis, currency: data.currency,
      generatedAt: data.generatedAt, kpis, trend, // Internal tabs (reconciliation notes, KPI sheet with "check before sending" warnings) stay firm-only.
      tabs: tabs.filter(t => t.title !== "Notes" && t.title !== "KPI Summary"),
    };
    await saveSnapshot(runId, payload);
    await finishRun(runId, sheet);
  } catch (error) {
    const message = error instanceof QboRefreshRevokedError ? "QuickBooks authorization expired. Reconnect this company under Companies."
      : error instanceof GoogleError ? error.message
      : error instanceof ReportShapeError ? error.message
      : error instanceof AccountingError || error instanceof AccessError ? error.message
      : "The report pack could not be generated. Please try again.";
    if (!(error instanceof AccountingError || error instanceof AccessError || error instanceof GoogleError || error instanceof ReportShapeError || error instanceof QboRefreshRevokedError)) {
      console.error("report pack generation failed", error instanceof Error ? error.name : "unknown");
    }
    await finishRun(runId, { error: message });
    throw new AccountingError(error instanceof GoogleError && error.code === "auth_revoked" ? 409 : 502, "pack_failed", message);
  }
  return getPackView(tenant, companyId);
}
