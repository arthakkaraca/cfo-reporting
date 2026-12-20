import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db, organizationsTable } from "@workspace/db";
import { buildAnalyticsPdf, pdfFilename } from "./pdf";
import { draftNarrative, pnlSummary } from "./narrative";
import { AccessError, requireCompany, requireConnectionManager, type Tenant } from "../access";
import { AccountingError } from "../accounting/errors";
import { QboRefreshRevokedError } from "../qbo/oauth";
import { connectionIdentity } from "../financial/service";
import { completedMonth } from "../financial/periods";
import { reportPreferences } from "../financial/qbo-reports";
import { flattenReport, groupTotal, totalColumn, ReportShapeError, type ReportTable } from "../report-packs/qbo-table";
import { createQboReader } from "../report-packs/service";
import { addMonths, monthEnd, parsePnlByMonth } from "../fpa/engine";
import { accountDrill, BENCHMARK_METRICS, compareBenchmarks, expenseSpikes, health, monthlyMetrics, partyDrill, ttmTotals,
  type AnalyticsSnapshot, type BenchmarkKey, type BenchmarkSet, type BsMonth, type Party } from "./engine";
import { claimRefresh, deleteBenchmarkSet, getCompanyBenchmark, getSnapshot, listBenchmarkSets, saveBenchmarkSet, saveRefreshError, saveSnapshot,
  setCompanyBenchmark, staleCompanies } from "./store";

export const STALE_HOURS = 20;

function partiesFrom(last: ReportTable | null, prior: ReportTable | null): Party[] | null {
  if (!last) return null;
  const col = (t: ReportTable) => { const i = t.columns.findIndex(c => /^amount$/i.test(c.title)); return i >= 0 ? i : totalColumn(t); };
  const read = (t: ReportTable | null) => {
    const map = new Map<string, number>();
    if (t && !t.noData) for (const r of t.rows) if (r.kind === "data" && r.label && !/^total/i.test(r.label)) map.set(r.label, (map.get(r.label) ?? 0) + (r.values[col(t)] ?? 0));
    return map;
  };
  const a = read(last), b = read(prior);
  return [...new Set([...a.keys(), ...b.keys()])].map(name => ({ name, last12: a.get(name) ?? 0, prior12: b.get(name) ?? 0 }));
}

/** Pulls 24 closed months of P&L by account and balance sheets, 12-vs-12 customer/product/vendor summaries and AR aging. */
async function pullSnapshot(tenant: Tenant, companyId: string): Promise<AnalyticsSnapshot> {
  const identity = await connectionIdentity(tenant, companyId);
  if (!identity) throw new AccountingError(409, "qbo_not_connected", "Connect this company to QuickBooks first (Accounting → Companies).");
  const read = await createQboReader(tenant, companyId, identity.realmId);
  const prefs = reportPreferences(await read("preferences"));
  const lastClosed = completedMonth();
  const months = Array.from({ length: 24 }, (_, i) => addMonths(lastClosed, i - 23));
  const start = `${months[0]}-01`, end = monthEnd(lastClosed);
  const last12 = { start_date: `${months[12]}-01`, end_date: end }, prior12 = { start_date: start, end_date: monthEnd(months[11]!) };
  const optional = (p: Promise<unknown>) => p.then(x => x, () => null); // some QBO plans lack product/vendor reports
  const [plRaw, bsRaw, arRaw, cl, cp, il, ip, vl, vp] = await Promise.all([
    read("reports/ProfitAndLoss", { start_date: start, end_date: end, accounting_method: prefs.basis, summarize_column_by: "Month" }),
    read("reports/BalanceSheet", { start_date: start, end_date: end, accounting_method: prefs.basis, summarize_column_by: "Month" }),
    optional(read("reports/AgedReceivables", { report_date: end })),
    optional(read("reports/CustomerSales", { ...last12, accounting_method: prefs.basis })), optional(read("reports/CustomerSales", { ...prior12, accounting_method: prefs.basis })),
    optional(read("reports/ItemSales", { ...last12, accounting_method: prefs.basis })), optional(read("reports/ItemSales", { ...prior12, accounting_method: prefs.basis })),
    optional(read("reports/VendorExpenses", { ...last12, accounting_method: prefs.basis })), optional(read("reports/VendorExpenses", { ...prior12, accounting_method: prefs.basis })),
  ]);
  const pnl = parsePnlByMonth(plRaw, months);
  const bs = flattenReport(bsRaw, "BalanceSheet");
  const bsMonths: BsMonth[] = months.map(month => {
    const c = bs.columns.findIndex(x => x.endDate === monthEnd(month));
    const g = (group: string) => (c >= 0 ? groupTotal(bs, group, c) : null);
    const inv = c >= 0 ? bs.rows.filter(r => r.kind === "data" && /inventory/i.test(r.label)).reduce((s, r) => s + (r.values[c] ?? 0), 0) : null;
    return { month, cash: g("BankAccounts"), ar: g("AR"), inventory: inv || null, currentAssets: g("CurrentAssets"), currentLiabilities: g("CurrentLiabilities"),
      ap: g("AP"), totalAssets: g("TotalAssets"), totalLiabilities: g("Liabilities"), equity: g("Equity") };
  });
  const safe = (raw: unknown, name: string) => { try { return raw ? flattenReport(raw, name) : null; } catch { return null; } };
  let arAging: AnalyticsSnapshot["arAging"] = null;
  const ar = safe(arRaw, "AgedReceivables");
  if (ar && !ar.noData) {
    const grand = [...ar.rows].reverse().find(r => r.kind === "summary" && r.depth === 0);
    const pick = (re: RegExp) => { const i = ar.columns.findIndex(c => re.test(c.title)); return i >= 0 && grand ? grand.values[i] ?? 0 : 0; };
    if (grand) arAging = { current: pick(/^current/i), d1_30: pick(/^1\s*-\s*30/), d31_60: pick(/^31/), d61_90: pick(/^61/), d90plus: pick(/^91|over/i), total: pick(/^total/i) };
  }
  return { version: 1, refreshedAt: new Date().toISOString(), currency: bs.currency ?? "USD", basis: prefs.basis, fyStartMonth: prefs.fiscalYearStartMonth,
    lastClosedMonth: lastClosed, months, accounts: pnl.accounts, bs: bsMonths, arAging,
    customers: partiesFrom(safe(cl, "CustomerSales"), safe(cp, "CustomerSales")),
    products: partiesFrom(safe(il, "ItemSales"), safe(ip, "ItemSales")),
    vendors: partiesFrom(safe(vl, "VendorExpenses"), safe(vp, "VendorExpenses")) };
}

export async function refreshAnalytics(tenant: Tenant, companyId: string): Promise<"refreshed" | "busy"> {
  await requireCompany(tenant, companyId);
  if (!(await claimRefresh(tenant.organizationId, companyId))) return "busy";
  try {
    await saveSnapshot(tenant.organizationId, companyId, await pullSnapshot(tenant, companyId));
    return "refreshed";
  } catch (error) {
    const message = error instanceof QboRefreshRevokedError ? "QuickBooks authorization expired. Reconnect this company under Companies."
      : error instanceof AccountingError || error instanceof AccessError || error instanceof ReportShapeError ? error.message : "The refresh did not complete.";
    await saveRefreshError(tenant.organizationId, companyId, message);
    if (!(error instanceof AccountingError || error instanceof AccessError)) console.error("analytics refresh failed", error instanceof Error ? error.message : "unknown");
    throw new AccountingError(502, "analytics_refresh_failed", message);
  }
}

/** Nightly: refresh every connected company whose analytics are older than STALE_HOURS, acting as the firm's first owner. */
export async function refreshStale(limit = 25): Promise<{ refreshed: number; failed: number; skipped: number }> {
  const out = { refreshed: 0, failed: 0, skipped: 0 };
  for (const c of (await staleCompanies(STALE_HOURS)).slice(0, limit)) {
    const tenant: Tenant = { userId: c.ownerUserId, organizationId: c.organizationId, organizationName: c.organizationName, role: "OWNER" };
    try { (await refreshAnalytics(tenant, c.companyId)) === "refreshed" ? out.refreshed++ : out.skipped++; }
    catch { out.failed++; }
  }
  return out;
}

export type AnalyticsView = {
  company: { id: string; name: string }; canEdit: boolean; qboConnected: boolean;
  refreshedAt: string | null; stale: boolean; lastError: string | null;
  data: null | {
    currency: string; basis: string; lastClosedMonth: string; months: string[];
    metrics: ReturnType<typeof monthlyMetrics>; ttm: ReturnType<typeof ttmTotals>; priorTtm: ReturnType<typeof ttmTotals>;
    health: ReturnType<typeof health>;
    revenueAccounts: ReturnType<typeof accountDrill>; expenseAccounts: ReturnType<typeof accountDrill>;
    customers: ReturnType<typeof partyDrill>; products: ReturnType<typeof partyDrill>; vendors: ReturnType<typeof partyDrill>;
    spikes: ReturnType<typeof expenseSpikes>; arAging: AnalyticsSnapshot["arAging"];
    benchmarks: ReturnType<typeof compareBenchmarks>;
    pnl: ReturnType<typeof pnlSummary>; narrative: ReturnType<typeof draftNarrative>;
  };
  benchmarkSets: BenchmarkSet[]; benchmarkSetId: string | null;
  metricsMeta: typeof BENCHMARK_METRICS;
};

export async function getAnalyticsView(tenant: Tenant, companyId: string): Promise<AnalyticsView> {
  const company = await requireCompany(tenant, companyId);
  const [identity, snap, sets, setId] = await Promise.all([connectionIdentity(tenant, companyId), getSnapshot(tenant.organizationId, companyId),
    listBenchmarkSets(tenant.organizationId), getCompanyBenchmark(tenant.organizationId, companyId)]);
  const set = sets.find(s => s.id === setId) ?? null;
  const s = snap.payload;
  const stale = !snap.refreshedAt || Date.now() - new Date(snap.refreshedAt).getTime() > STALE_HOURS * 3600_000;
  let data: AnalyticsView["data"] = null;
  if (s) {
    const bench = compareBenchmarks(s, set);
    data = { currency: s.currency, basis: s.basis, lastClosedMonth: s.lastClosedMonth, months: s.months,
      metrics: monthlyMetrics(s), ttm: ttmTotals(s), priorTtm: ttmTotals(s, s.months.length - 13), health: health(s, bench),
      revenueAccounts: accountDrill(s, ["Income"]), expenseAccounts: accountDrill(s, ["COGS", "Expenses"]),
      customers: partyDrill(s.customers), products: partyDrill(s.products), vendors: partyDrill(s.vendors),
      spikes: expenseSpikes(s), arAging: s.arAging, benchmarks: bench, pnl: pnlSummary(s), narrative: draftNarrative(s) };
  }
  return { company: { id: company.id, name: company.name }, canEdit: tenant.role !== "MEMBER", qboConnected: !!identity,
    refreshedAt: snap.refreshedAt, stale, lastError: snap.lastError, data, benchmarkSets: sets, benchmarkSetId: set?.id ?? null, metricsMeta: BENCHMARK_METRICS };
}

const metricKeys = Object.keys(BENCHMARK_METRICS) as [BenchmarkKey, ...BenchmarkKey[]];
const bench = z.object({ lower: z.number().finite().nullable(), median: z.number().finite(), upper: z.number().finite().nullable() }).strict();
const action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("refresh") }).strict(),
  z.object({ action: z.literal("saveSet"), id: z.string().uuid().optional(), name: z.string().trim().min(1).max(120), source: z.string().trim().max(300),
    metrics: z.record(z.enum(metricKeys), bench) }).strict(),
  z.object({ action: z.literal("deleteSet"), id: z.string().uuid() }).strict(),
  z.object({ action: z.literal("assignSet"), id: z.string().uuid().nullable() }).strict(),
]);

export async function analyticsAction(tenant: Tenant, companyId: string, raw: unknown): Promise<AnalyticsView & { message?: string }> {
  await requireCompany(tenant, companyId);
  const parsed = action.safeParse(raw);
  if (!parsed.success) throw new AccountingError(400, "invalid_analytics_request", "Some values are missing or out of range.");
  const input = parsed.data;
  requireConnectionManager(tenant);
  if (input.action === "refresh") {
    const r = await refreshAnalytics(tenant, companyId);
    return { ...(await getAnalyticsView(tenant, companyId)), message: r === "busy" ? "A refresh is already running; the page will show it when it finishes." : "Analytics refreshed from QuickBooks." };
  }
  try {
    if (input.action === "saveSet") {
      for (const [k, v] of Object.entries(input.metrics)) {
        if ((v.lower !== null && v.lower > v.median) || (v.upper !== null && v.upper < v.median)) throw new AccountingError(400, "invalid_benchmark", `${BENCHMARK_METRICS[k as BenchmarkKey].label}: lower ≤ median ≤ upper.`);
      }
      const id = await saveBenchmarkSet(tenant.organizationId, { id: input.id, name: input.name, source: input.source, metrics: input.metrics });
      if (!input.id) await setCompanyBenchmark(tenant.organizationId, companyId, id);
      return { ...(await getAnalyticsView(tenant, companyId)), message: input.id ? "Benchmark set saved." : "Benchmark set created and assigned to this company." };
    }
    if (input.action === "deleteSet") { await deleteBenchmarkSet(tenant.organizationId, input.id); return { ...(await getAnalyticsView(tenant, companyId)), message: "Benchmark set deleted." }; }
    await setCompanyBenchmark(tenant.organizationId, companyId, input.id);
    return { ...(await getAnalyticsView(tenant, companyId)), message: input.id ? "Benchmark set assigned." : "Benchmarks removed for this company." };
  } catch (e) {
    if (e instanceof Error && e.message === "benchmark_missing") throw new AccountingError(409, "benchmark_missing", "That benchmark set no longer exists.");
    throw e;
  }
}

// ---- Branded PDF report (any firm member may download) ----
const pdfRequest = z.object({ summary: z.string().max(6000).default(""), alerts: z.array(z.number().int().min(0).max(200)).max(200).nullable().default(null),
  narrative: z.array(z.object({ key: z.enum(["revenue", "cogs", "opex", "operatingIncome", "other", "netIncome"]), text: z.string().max(4000) }).strict()).max(6).default([]) }).strict();
export async function analyticsPdf(tenant: Tenant, companyId: string, raw: unknown): Promise<{ bytes: Uint8Array; filename: string }> {
  const parsed = pdfRequest.safeParse(raw);
  if (!parsed.success) throw new AccountingError(400, "invalid_pdf_request", "The report options are not valid.");
  const view = await getAnalyticsView(tenant, companyId);
  if (!view.data) throw new AccountingError(409, "analytics_not_loaded", "Refresh analytics from QuickBooks before creating the PDF.");
  const [org] = await db.select({ name: organizationsTable.name }).from(organizationsTable).where(eq(organizationsTable.id, tenant.organizationId));
  let logo: { bytes: Uint8Array; type: "png" | "jpg" } | null = null;
  for (const [name, type] of [["logo.png", "png"], ["logo.jpg", "jpg"]] as const) {
    try { logo = { bytes: new Uint8Array(await readFile(path.join(process.cwd(), "public", "brand", name))), type }; break; } catch { /* try next */ }
  }
  const bytes = await buildAnalyticsPdf({ firmName: org?.name ?? "Your accountant", companyName: view.company.name, data: view.data, logo,
    summary: parsed.data.summary, alertIndexes: parsed.data.alerts, narrative: parsed.data.narrative, preparedOn: new Date() });
  return { bytes, filename: pdfFilename(view.company.name, view.data.lastClosedMonth) };
}
