import "server-only";
import { z } from "zod";
import { AccessError, requireCompany, requireConnectionManager, type Tenant } from "../access";
import { AccountingError } from "../accounting/errors";
import { QboRefreshRevokedError } from "../qbo/oauth";
import { connectionIdentity } from "../financial/service";
import { completedMonth } from "../financial/periods";
import { reportPreferences } from "../financial/qbo-reports";
import { flattenReport, groupTotal, ReportShapeError } from "../report-packs/qbo-table";
import { createQboReader, googleForCompany } from "../report-packs/service";
import { createSpreadsheet, GoogleError, replaceSpreadsheet, shareFile } from "../report-packs/google";
import { getGoogleConnection } from "../report-packs/store";
import { addMonths, CATEGORIES, defaultDrivers, fiscalMonths, MAX_FORECAST_MONTHS, monthEnd, monthSpan, parsePnlByMonth, SCENARIOS, seedBudget, type MonthlyByAccount } from "./engine";
import { buildModel, fpaPayload, fpaTabs, fyLabel, type Model } from "./output";
import { budgetTemplate, BudgetImportError, parseBudgetWorkbook } from "./excel";
import { activeClientEmails, createPlan, getPlan, getPublication, listPlanYears, publishPlan, unpublishPlan, updatePlan, type ActualsSnapshot, type Plan } from "./store";

export type FpaView = {
  company: { id: string; name: string }; canEdit: boolean; qboConnected: boolean; googleConnected: boolean;
  years: number[]; fiscalYear: number; plan: Omit<Plan, "actuals"> & { actualsRefreshedAt: string | null } | null;
  model: Model | null; published: { fiscalYear: number | null; publishedAt: string; commentary: string | null } | null; clientCount: number;
};

export async function getFpaView(tenant: Tenant, companyId: string, requestedYear?: number): Promise<FpaView> {
  const company = await requireCompany(tenant, companyId);
  const [identity, google, years, pub, clients] = await Promise.all([
    connectionIdentity(tenant, companyId), getGoogleConnection(tenant.organizationId), listPlanYears(tenant.organizationId, companyId),
    getPublication(tenant.organizationId, companyId), activeClientEmails(tenant.organizationId, companyId).catch(() => [] as string[]),
  ]);
  const fiscalYear = requestedYear ?? years[0] ?? Number(completedMonth().slice(0, 4));
  const plan = await getPlan(tenant.organizationId, companyId, fiscalYear);
  const model = plan?.actuals ? buildModel(plan.fiscalYear, plan.fyStartMonth, plan.budget, plan.scenarios, plan.actuals, plan.range) : null;
  const { actuals, ...rest } = plan ?? ({} as Plan);
  return {
    company: { id: company.id, name: company.name }, canEdit: tenant.role !== "MEMBER", qboConnected: !!identity, googleConnected: !!google,
    years, fiscalYear, plan: plan ? { ...rest, actualsRefreshedAt: actuals?.refreshedAt ?? null } : null, model,
    published: pub ? { fiscalYear: pub.planId === plan?.id ? plan.fiscalYear : null, publishedAt: pub.publishedAt, commentary: pub.commentary } : null,
    clientCount: clients.length,
  };
}

/** Pulls this and last fiscal year's monthly P&L by account and the last closed month's balances. */
async function fetchActuals(tenant: Tenant, companyId: string, fiscalYear: number | null): Promise<{ snapshot: ActualsSnapshot; fyStartMonth: number }> {
  const identity = await connectionIdentity(tenant, companyId);
  if (!identity) throw new AccountingError(409, "qbo_not_connected", "Connect this company to QuickBooks first (Accounting → Companies).");
  const read = await createQboReader(tenant, companyId, identity.realmId);
  const prefs = reportPreferences(await read("preferences"));
  const lastClosed = completedMonth();
  const fy = fiscalYear ?? (() => { // the fiscal year containing the last closed month
    const [y, m] = lastClosed.split("-").map(Number) as [number, number];
    return m >= prefs.fiscalYearStartMonth ? y : y - 1;
  })();
  const current = fiscalMonths(fy, prefs.fiscalYearStartMonth), prior = fiscalMonths(fy - 1, prefs.fiscalYearStartMonth);
  const closedMonths = current.filter(m => m <= lastClosed).length;
  const pnl = (months: string[]) => read("reports/ProfitAndLoss", { start_date: `${months[0]}-01`, end_date: monthEnd(months[months.length - 1]!),
    accounting_method: prefs.basis, summarize_column_by: "Month" });
  const lastClosedInRange = lastClosed >= prior[0]! ? lastClosed : null;
  const [priorRaw, currentRaw, bsRaw] = await Promise.all([
    pnl(prior),
    closedMonths ? pnl(current.slice(0, closedMonths)) : Promise.resolve(null),
    lastClosedInRange ? read("reports/BalanceSheet", { start_date: monthEnd(lastClosed), end_date: monthEnd(lastClosed), accounting_method: prefs.basis, summarize_column_by: "Total" }) : Promise.resolve(null),
  ]);
  const priorData = parsePnlByMonth(priorRaw, prior);
  const currentData: MonthlyByAccount = currentRaw ? parsePnlByMonth(currentRaw, current) : { months: current, accounts: [] };
  let balances: ActualsSnapshot["balances"] = null, currency = "USD";
  if (bsRaw) {
    const bs = flattenReport(bsRaw, "BalanceSheet"); currency = bs.currency ?? currency;
    const col = Math.max(0, bs.columns.length - 1);
    balances = { cash: groupTotal(bs, "BankAccounts", col) ?? 0, ar: groupTotal(bs, "AR", col) ?? 0, ap: groupTotal(bs, "AP", col) ?? 0, asOf: monthEnd(lastClosed) };
  }
  return { fyStartMonth: prefs.fiscalYearStartMonth, snapshot: { refreshedAt: new Date().toISOString(), basis: prefs.basis, currency,
    current: currentData, prior: priorData, closedMonths, lastClosedMonth: lastClosedInRange, balances } };
}

const money = z.number().finite().min(-1e12).max(1e12);
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const drivers = z.object({
  revenueGrowthPct: z.number().finite().min(-50).max(50), grossMarginPct: z.number().finite().min(-100).max(100).nullable(),
  opexGrowthPct: z.number().finite().min(-50).max(50),
  hires: z.array(z.object({ month, monthlyCost: money, label: z.string().max(100) }).strict()).max(50),
  cashItems: z.array(z.object({ month, amount: money, label: z.string().max(100), kind: z.enum(["investing", "financing", "other"]).optional() }).strict()).max(50),
  dsoDays: z.number().finite().min(0).max(365).nullable(), dpoDays: z.number().finite().min(0).max(365).nullable(),
  accountOverrides: z.record(z.string().min(1).max(200), z.discriminatedUnion("mode", [
    z.object({ mode: z.literal("growth"), pct: z.number().finite().min(-50).max(100) }).strict(),
    z.object({ mode: z.literal("fixed"), amount: money }).strict(),
  ])).optional(),
}).strict();
const year = z.number().int().min(2000).max(2100);
const action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create"), fiscalYear: year, revenueGrowthPct: z.number().finite().min(-90).max(500), costGrowthPct: z.number().finite().min(-90).max(500) }).strict(),
  z.object({ action: z.literal("refresh"), fiscalYear: year }).strict(),
  z.object({ action: z.literal("saveBudget"), fiscalYear: year, budget: z.array(z.object({ id: z.string().min(1).max(200), name: z.string().min(1).max(300),
    category: z.enum(CATEGORIES as [string, ...string[]]), amounts: z.array(money).length(12) }).strict()).max(2000) }).strict(),
  z.object({ action: z.literal("saveScenario"), fiscalYear: year, scenario: z.enum(["base", "upside", "downside"]), drivers }).strict(),
  z.object({ action: z.literal("saveRange"), fiscalYear: year, from: month.nullable(), to: month.nullable() }).strict(),
  z.object({ action: z.literal("exportSheet"), fiscalYear: year, share: z.boolean().default(false) }).strict(),
  z.object({ action: z.literal("publish"), fiscalYear: year, commentary: z.string().max(5000).optional() }).strict(),
  z.object({ action: z.literal("unpublish") }).strict(),
]);

export async function fpaAction(tenant: Tenant, companyId: string, raw: unknown): Promise<FpaView & { message?: string }> {
  requireConnectionManager(tenant);
  const company = await requireCompany(tenant, companyId);
  const parsed = action.safeParse(raw);
  if (!parsed.success) throw new AccountingError(400, "invalid_fpa_request", "Some values are out of range or missing. Check the numbers and try again.");
  const input = parsed.data;
  try {
    if (input.action === "unpublish") { await unpublishPlan(tenant.organizationId, companyId); return { ...(await getFpaView(tenant, companyId)), message: "The plan was removed from the client dashboard." }; }
    if (input.action === "create") {
      if (await getPlan(tenant.organizationId, companyId, input.fiscalYear)) throw new AccountingError(409, "plan_exists", "A plan for that fiscal year already exists.");
      const { snapshot, fyStartMonth } = await fetchActuals(tenant, companyId, input.fiscalYear);
      const budget = seedBudget(snapshot.prior, { revenuePct: input.revenueGrowthPct, costPct: input.costGrowthPct });
      const scenarios = Object.fromEntries(SCENARIOS.map(s => [s, defaultDrivers(s)]));
      await createPlan(tenant.organizationId, companyId, tenant.userId, input.fiscalYear, fyStartMonth, budget, scenarios, snapshot);
      return { ...(await getFpaView(tenant, companyId, input.fiscalYear)),
        message: budget.length ? `Plan created. The budget is seeded from ${fyLabel(input.fiscalYear - 1, fyStartMonth)} actuals; edit any month below.` : "Plan created. Last year had no activity in QuickBooks, so the budget starts empty; add amounts below." };
    }
    const plan = await getPlan(tenant.organizationId, companyId, input.fiscalYear);
    if (!plan) throw new AccountingError(409, "plan_missing", "Create the plan for this fiscal year first.");
    if (input.action === "refresh") {
      const { snapshot } = await fetchActuals(tenant, companyId, plan.fiscalYear);
      await updatePlan(plan.id, tenant.organizationId, { actuals: snapshot });
      return { ...(await getFpaView(tenant, companyId, plan.fiscalYear)), message: "Actuals refreshed from QuickBooks." };
    }
    if (input.action === "saveBudget") {
      await updatePlan(plan.id, tenant.organizationId, { budget: input.budget.map(b => ({ ...b, category: b.category as (typeof CATEGORIES)[number] })) });
      return { ...(await getFpaView(tenant, companyId, plan.fiscalYear)), message: "Budget saved." };
    }
    if (input.action === "saveScenario") {
      await updatePlan(plan.id, tenant.organizationId, { scenarios: { ...plan.scenarios, [input.scenario]: input.drivers } });
      return { ...(await getFpaView(tenant, companyId, plan.fiscalYear)), message: "Scenario saved." };
    }
    if (input.action === "saveRange") {
      if (!input.from || !input.to) { await updatePlan(plan.id, tenant.organizationId, { range: null }); return { ...(await getFpaView(tenant, companyId, plan.fiscalYear)), message: "Forecast period reset to the 12 months after the last closed month." }; }
      if (input.to < input.from) throw new AccountingError(400, "invalid_range", "The forecast end month must be on or after the start month.");
      if (monthSpan(input.from, input.to) > MAX_FORECAST_MONTHS) throw new AccountingError(400, "invalid_range", `Choose a period of at most ${MAX_FORECAST_MONTHS} months.`);
      await updatePlan(plan.id, tenant.organizationId, { range: { from: input.from, to: input.to } });
      const v = await getFpaView(tenant, companyId, plan.fiscalYear);
      const f = v.model?.forecasts.base;
      const clamped = f && (f.startMonth !== input.from || f.endMonth !== input.to);
      return { ...v, message: clamped ? `Forecast period saved. It can't start before ${f!.firstOpenMonth} (the first month without actuals) or run more than ${MAX_FORECAST_MONTHS} months past it, so it shows ${f!.startMonth} to ${f!.endMonth}.` : "Forecast period saved." };
    }
    if (!plan.actuals) throw new AccountingError(409, "actuals_missing", "Refresh actuals from QuickBooks first.");
    const model = buildModel(plan.fiscalYear, plan.fyStartMonth, plan.budget, plan.scenarios, plan.actuals, plan.range);
    if (input.action === "publish") {
      await publishPlan(tenant.organizationId, companyId, plan.id, tenant.userId, fpaPayload(model, plan.fyStartMonth), input.commentary?.trim() || null);
      return { ...(await getFpaView(tenant, companyId, plan.fiscalYear)), message: `${model.fyLabel} budget and forecast are now on ${company.name}'s dashboard.` };
    }
    // exportSheet
    const { token, folder } = await googleForCompany(tenant, company);
    const tabs = fpaTabs(company.name, model);
    const sheet = (plan.spreadsheetId ? await replaceSpreadsheet(token, plan.spreadsheetId, tabs) : null)
      ?? await createSpreadsheet(token, folder, `${company.name} - Budget and Forecast - ${model.fyLabel}`, tabs);
    await updatePlan(plan.id, tenant.organizationId, { sheet: { id: sheet.spreadsheetId, url: sheet.url } });
    let message = "Google Sheet updated.";
    if (input.share) {
      const emails = await activeClientEmails(tenant.organizationId, companyId);
      for (const email of emails) await shareFile(token, sheet.spreadsheetId, email, `${company.name}: budget and forecast for ${model.fyLabel}`);
      message = emails.length ? `Google Sheet updated and shared (view only) with ${emails.length} client contact${emails.length === 1 ? "" : "s"}.` : "Google Sheet updated. No clients are invited yet, so it wasn't shared.";
    }
    return { ...(await getFpaView(tenant, companyId, plan.fiscalYear)), message };
  } catch (error) {
    if (error instanceof AccountingError || error instanceof AccessError) throw error;
    if (error instanceof QboRefreshRevokedError) throw new AccountingError(409, "qbo_reconnect_required", "QuickBooks authorization expired. Reconnect this company under Companies.");
    if (error instanceof GoogleError) throw new AccountingError(error.code === "auth_revoked" ? 409 : 502, "google_failed", error.message);
    if (error instanceof ReportShapeError) throw new AccountingError(502, "qbo_shape", error.message);
    console.error("fpa action failed", error instanceof Error ? error.message : "unknown");
    throw new AccountingError(502, "fpa_failed", "That didn't complete. Please try again.");
  }
}
export { addMonths };

// ---- Excel budget template / import ----

function budgetUniverse(plan: Plan) {
  // Every account the budget could reference: current budget lines plus accounts with actuals in either year.
  const map = new Map<string, { id: string; name: string; category: (typeof CATEGORIES)[number] }>();
  for (const b of plan.budget) map.set(b.id, { id: b.id, name: b.name, category: b.category });
  for (const src of [plan.actuals?.prior, plan.actuals?.current]) for (const a of src?.accounts ?? []) if (!map.has(a.id)) map.set(a.id, { id: a.id, name: a.name, category: a.category });
  return [...map.values()];
}
export async function budgetTemplateFile(tenant: Tenant, companyId: string, fiscalYear: number) {
  const company = await requireCompany(tenant, companyId);
  const plan = await getPlan(tenant.organizationId, companyId, fiscalYear);
  if (!plan) throw new AccountingError(409, "plan_missing", "Create the plan for this fiscal year first.");
  const months = fiscalMonths(plan.fiscalYear, plan.fyStartMonth);
  const lines = budgetUniverse(plan).map(u => plan.budget.find(b => b.id === u.id) ?? { ...u, amounts: Array(12).fill(0) as number[] });
  const name = fyLabel(plan.fiscalYear, plan.fyStartMonth);
  return { buffer: await budgetTemplate(company.name, name, months, lines), filename: `${company.name} - Budget template - ${name}.xlsx`.replace(/[^A-Za-z0-9 ._-]/g, "") };
}
export async function importBudgetFile(tenant: Tenant, companyId: string, fiscalYear: number, file: ArrayBuffer): Promise<FpaView & { message: string }> {
  requireConnectionManager(tenant);
  await requireCompany(tenant, companyId);
  const plan = await getPlan(tenant.organizationId, companyId, fiscalYear);
  if (!plan) throw new AccountingError(409, "plan_missing", "Create the plan for this fiscal year first.");
  try {
    const { lines, skipped } = await parseBudgetWorkbook(file, fiscalMonths(plan.fiscalYear, plan.fyStartMonth), budgetUniverse(plan));
    await updatePlan(plan.id, tenant.organizationId, { budget: lines });
    const total = (c: string) => lines.filter(l => l.category === c).reduce((s, l) => s + l.amounts.reduce((a, b) => a + b, 0), 0);
    const fmt = (v: number) => new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(v);
    return { ...(await getFpaView(tenant, companyId, plan.fiscalYear)),
      message: `Imported ${lines.length} budget line${lines.length === 1 ? "" : "s"} (revenue ${fmt(total("Income"))}, operating expenses ${fmt(total("Expenses"))}).` +
        (skipped.length ? ` Skipped ${skipped.length}: ${skipped.slice(0, 5).join("; ")}${skipped.length > 5 ? "; …" : ""}.` : "") };
  } catch (e) {
    if (e instanceof BudgetImportError) throw new AccountingError(422, "budget_import", e.message);
    throw e;
  }
}
