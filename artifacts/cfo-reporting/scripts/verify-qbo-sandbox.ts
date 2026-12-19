/**
 * Read-only live verification. Bundle using the documented esbuild command.
 * Never saves native payloads, names, realm IDs, or credentials.
 * Existing token-store refresh is the only permitted database write.
 */
import assert from "node:assert/strict";
import { and, eq, sql } from "drizzle-orm";
import { db, pool, usersTable, organizationMembershipsTable, organizationsTable, qboConnectionsTable, accountsTable } from "@workspace/db";
import { requireCompany, requireConnectionManager } from "../lib/access";
import { getValidAccessToken } from "../lib/qbo/token-store";
import { AccountingError } from "../lib/accounting/errors";
import { qboFinancialReader, parseProfitAndLoss, reportPreferences } from "../lib/financial/qbo-reports";
import { reportingPeriods, validateMonth } from "../lib/financial/periods";
import { aggregateFinancials } from "../lib/financial/aggregation";
import { periodKeys, type Category, type FinancialSnapshot, type SourceReport } from "../lib/financial/types";

type ObjectRow = Record<string, any>;
const scale = 100_000_000n;
// Independent lexical arithmetic; does not call the production decimal helpers.
function exact(value: unknown): bigint {
  if (value === "") return 0n;
  assert.equal(typeof value, "string");
  const match = /^(-?)(\d+)(?:\.(\d{1,8}))?$/.exec(value as string);
  assert.ok(match, "Unsupported native numeric representation");
  return (match[1] ? -1n : 1n) * (BigInt(match[2]!) * scale + BigInt((match[3] ?? "").padEnd(8, "0")));
}
function amount(value: bigint): string {
  const absolute = value < 0n ? -value : value;
  const fraction = String(absolute % scale).padStart(8, "0").replace(/0+$/, "");
  return `${value < 0n ? "-" : ""}${absolute / scale}${fraction ? "." + fraction : ""}`;
}
const categorySet = new Set(["Income", "COGS", "Expenses", "OtherIncome", "OtherExpenses"]);
function auditNative(payload: ObjectRow) {
  const activity = new Map<string, { category: Category; value: bigint }>();
  const totals: Record<string, bigint> = {};
  const counts = { dataRows: 0, parentSections: 0, parentOwnNonzero: 0, missingOrAmbiguousIds: 0 };
  const idProblems: string[] = [];
  const seen = new Set<string>();
  // Identity preflight precedes all amount/rollup checks. A numeric or structural
  // failure must not conceal a missing or duplicated account identity.
  const identities = (rows: ObjectRow[] | undefined, inherited?: Category, path = "Rows.Row", depth = 0) => {
    assert.ok(depth <= 50, "Native report nesting exceeds supported limit");
    for (const [index, row] of (rows ?? []).entries()) {
      const here = `${path}[${index}]`;
      const category = categorySet.has(row.group) ? row.group as Category : inherited;
      const cells = row.type === "Data" ? row.ColData :
        row.Header && (row.Header.ColData?.[0]?.id != null || (!row.group && category)) ? row.Header.ColData : null;
      if (cells) {
        const id = cells[0]?.id;
        if (typeof id !== "string" || !id.trim() || id.length > 200 || seen.has(id)) idProblems.push(here);
        else seen.add(id);
      } else if (row.type === "Data") idProblems.push(here);
      identities(row.Rows?.Row, category, `${here}.Rows.Row`, depth + 1);
    }
  };
  identities(payload.Rows?.Row);
  if (idProblems.length) throw new AccountingError(502, "account_ids_unavailable", `Missing/ambiguous native IDs at ${idProblems.join(", ")}. Stopped without name matching.`);
  const collect = (cells: ObjectRow[], category: Category | undefined, value: bigint, path: string) => {
    const id = cells?.[0]?.id;
    if (typeof id !== "string" || !id.trim() || id.length > 200 || activity.has(id)) {
      counts.missingOrAmbiguousIds++;
      idProblems.push(path);
      return;
    }
    assert.ok(category, `Activity outside native category at ${path}`);
    activity.set(id, { category, value });
  };
  const walk = (rows: ObjectRow[] | undefined, inherited?: Category, path = "Rows.Row"): bigint => {
    let value = 0n;
    for (const [index, row] of (rows ?? []).entries()) {
      const here = `${path}[${index}]`;
      const category = categorySet.has(row.group) ? row.group as Category : inherited;
      if (row.type === "Data") {
        counts.dataRows++;
        const direct = exact(row.ColData?.[1]?.value);
        collect(row.ColData, category, direct, here);
        value += direct;
      } else {
        assert.equal(row.type, "Section", `Unsupported row at ${here}`);
        const children = walk(row.Rows?.Row, category, `${here}.Rows.Row`);
        const summary = row.Summary ? exact(row.Summary.ColData?.[1]?.value) : null;
        const heading = row.Header?.ColData;
        let own = 0n;
        // In the uncustomized report, group-bearing sections are organizational;
        // an ungrouped heading in a category is an account-parent candidate,
        // even when its own activity is blank or zero.
        if (heading && (heading[0]?.id != null || (!row.group && category))) {
          counts.parentSections++;
          if (summary === null) throw new Error(`Parent summary unavailable at ${here}`);
          own = summary - children;
          if (own !== 0n) counts.parentOwnNonzero++;
          collect(heading, category, own, `${here}.Header`);
          if (heading[1]?.value !== "") assert.equal(exact(heading[1]?.value), own, `Parent own amount mismatch at ${here}`);
        } else if (heading && exact(heading[1]?.value) !== 0n) {
          counts.missingOrAmbiguousIds++;
          idProblems.push(`${here}.Header`);
        }
        if (row.group && summary !== null) {
          assert.equal(totals[row.group], undefined, `Duplicate native total at ${here}`);
          totals[row.group] = summary;
          if (categorySet.has(row.group)) assert.equal(summary, children + own, `Native category rollup mismatch at ${here}`);
        }
        value += children + own;
      }
    }
    return value;
  };
  walk(payload.Rows?.Row);
  if (idProblems.length) throw new AccountingError(502, "account_ids_unavailable", `Missing/ambiguous native IDs at ${idProblems.join(", ")}. Stopped without name matching.`);
  return { activity, totals, counts };
}
async function fingerprint(companyId: string) {
  const result = await db.execute(sql`
    SELECT
      (SELECT md5(coalesce(string_agg(row_to_json(a)::text, '' ORDER BY a.id), '')) FROM accounts a WHERE a.company_id = ${companyId}::uuid) AS accounts,
      (SELECT md5(coalesce(string_agg(row_to_json(m)::text, '' ORDER BY m.account_id), '')) FROM account_mappings m WHERE m.company_id = ${companyId}::uuid) AS mappings,
      (SELECT md5(coalesce(string_agg(row_to_json(t)::text, '' ORDER BY t.template_id), '')) FROM company_report_templates t WHERE t.company_id = ${companyId}::uuid) AS assignments,
      (SELECT md5(coalesce(string_agg(row_to_json(s)::text, '' ORDER BY s.id), '')) FROM financial_report_snapshots s WHERE s.company_id = ${companyId}::uuid) AS snapshots
  `);
  return result.rows[0];
}
async function main() {
  assert.ok(process.env.NODE_ENV !== "production" && process.env.REPLIT_DEPLOYMENT !== "1", "Development verification only; never run in a deployment");
  const [companyId, userId, requestedMonth] = process.argv.slice(2);
  assert.ok(companyId && userId && requestedMonth, "Usage: verification.cjs COMPANY_UUID AUTHORIZED_USER_UUID YYYY-MM");
  const month = validateMonth(requestedMonth);
  const [tenant] = await db.select({
    userId: usersTable.id, organizationId: organizationsTable.id,
    organizationName: organizationsTable.name, role: organizationMembershipsTable.role,
  }).from(usersTable).innerJoin(organizationMembershipsTable, eq(usersTable.id, organizationMembershipsTable.userId))
    .innerJoin(organizationsTable, eq(organizationsTable.id, organizationMembershipsTable.organizationId))
    .where(eq(usersTable.id, userId));
  assert.ok(tenant, "Authorized development membership required");
  requireConnectionManager(tenant);
  await requireCompany(tenant, companyId);
  const [connection] = await db.select({ realmId: qboConnectionsTable.realmId, integrationId: qboConnectionsTable.integrationId })
    .from(qboConnectionsTable).where(eq(qboConnectionsTable.companyId, companyId));
  assert.ok(connection, "Owner-controlled sandbox connection required");
  const before = await fingerprint(companyId);
  const evidence: ObjectRow = { month, checkedAt: new Date().toISOString(), endpointHost: "sandbox-quickbooks.api.intuit.com", periods: {} };
  let nativeShape: ObjectRow[] = [];
  try {
    const read = await qboFinancialReader(connection.realmId, rejected => getValidAccessToken(tenant, companyId, rejected));
    const preferences = reportPreferences(await read("preferences"));
    evidence.preferences = preferences;
    const ranges = reportingPeriods(month, preferences.fiscalYearStartMonth);
    const reports = {} as Record<typeof periodKeys[number], SourceReport>;
    for (const key of periodKeys) {
      const period = ranges[key];
      const native = await read("reports/ProfitAndLoss", {
        start_date: period.start, end_date: period.end,
        accounting_method: preferences.basis, summarize_column_by: "Total",
      }) as ObjectRow;
      evidence.lastNativeMetadata = {
        periodKey: key, reportName: native.Header?.ReportName, basis: native.Header?.ReportBasis,
        start: native.Header?.StartPeriod, end: native.Header?.EndPeriod, generatedAt: native.Header?.Time,
        summarizeColumnsBy: native.Header?.SummarizeColumnsBy, currency: native.Header?.Currency,
        options: native.Header?.Option?.filter((option: ObjectRow) => ["AccountingStandard", "NoReportData"].includes(option.Name)),
        columns: native.Columns?.Column?.map((column: ObjectRow) => ({ type: column.ColType })),
      };
      nativeShape = [];
      const shape = (rows: ObjectRow[] | undefined, path = "Rows.Row") => {
        for (const [index, row] of (rows ?? []).entries()) {
          const here = `${path}[${index}]`;
          nativeShape.push({ path: here, type: row.type, group: row.group,
            dataIdPresent: row.ColData ? typeof row.ColData[0]?.id === "string" && !!row.ColData[0].id : undefined,
            dataAmountType: row.ColData ? typeof row.ColData[1]?.value : undefined,
            headerIdPresent: row.Header ? typeof row.Header.ColData?.[0]?.id === "string" && !!row.Header.ColData[0].id : undefined,
            headerAmountType: row.Header ? typeof row.Header.ColData?.[1]?.value : undefined,
            summaryAmountType: row.Summary ? typeof row.Summary.ColData?.[1]?.value : undefined });
          shape(row.Rows?.Row, `${here}.Rows.Row`);
        }
      };
      shape(native.Rows?.Row);
      const nativeEmpty = native.Header?.Option?.some((option: ObjectRow) => option.Name === "NoReportData" && option.Value === "true");
      if (nativeEmpty && native.Columns?.Column?.length === 1) {
        // Accept only the explicit, validated no-activity variant. An absent
        // native total stays absent; there is no native-zero comparison.
        const unexpectedActivity = nativeShape.filter(row => row.type === "Data" || row.headerIdPresent ||
          (row.headerAmountType !== undefined && !row.group));
        if (unexpectedActivity.length) throw new AccountingError(502, "account_ids_unavailable", "No-data response contains ambiguous activity; stopped without a workaround.");
        assert.equal(native.Header.ReportBasis, preferences.basis);
        assert.equal(native.Header.StartPeriod, period.start);
        assert.equal(native.Header.EndPeriod, period.end);
        const parsed = parseProfitAndLoss(native, period, preferences.basis);
        assert.equal(parsed.netIncome, null);
        assert.equal(parsed.accounts.length, 0);
        assert.deepEqual(parsed.totals, {});
        reports[key] = parsed;
        evidence.periods[key] = {
          ...period, basis: native.Header.ReportBasis, currency: native.Header.Currency,
          generatedAt: native.Header.Time, noReportData: true, accountCount: 0,
          columnTypes: ["Account"], moneyColumnPresent: false, nativeNetIncome: null,
          difference: null, parserStatus: "accepted", nativeShape,
          independentNetIncome: "0", absoluteActivity: "0", nonzeroAccounts: 0,
          dataRows: 0, parentSections: 0, missingOrAmbiguousIds: 0,
          comparisonStatus: "No activity; QBO supplied no native monetary total. No snapshot saved.",
        };
        continue;
      }
      const audit = auditNative(native);
      const parsed = parseProfitAndLoss(native, period, preferences.basis);
      assert.equal(parsed.accounts.length, audit.activity.size);
      let signed = 0n, absolute = 0n, nonzero = 0;
      for (const account of parsed.accounts) {
        const checked = audit.activity.get(account.qboAccountId);
        assert.ok(checked, "Parser introduced an account not present by ID");
        assert.equal(account.category, checked.category);
        assert.equal(exact(account.amount), checked.value);
        signed += checked.value * (["Income", "OtherIncome"].includes(checked.category) ? 1n : -1n);
        absolute += checked.value < 0n ? -checked.value : checked.value;
        if (checked.value !== 0n) nonzero++;
      }
      const nativeNet = audit.totals.NetIncome;
      if (nativeNet === undefined) {
        assert.equal(parsed.noReportData, true);
        assert.equal(signed, 0n);
        assert.equal(parsed.netIncome, null);
      } else assert.equal(signed, nativeNet, "Native net income differs from independently extracted source");
      reports[key] = parsed;
      evidence.periods[key] = {
        ...period, basis: parsed.basis, currency: parsed.currency, generatedAt: parsed.generatedAt,
        ...audit.counts, accountCount: parsed.accounts.length, nonzeroAccounts: nonzero,
        nativeTotals: Object.fromEntries(Object.entries(audit.totals).map(([group, total]) => [group, amount(total)])),
        nativeNetIncome: nativeNet === undefined ? null : amount(nativeNet), independentNetIncome: amount(signed),
        difference: nativeNet === undefined ? null : amount(signed - nativeNet), absoluteActivity: amount(absolute), noReportData: parsed.noReportData,
        parserStatus: "accepted",
      };
    }
    const local = await db.select().from(accountsTable).where(and(eq(accountsTable.companyId, companyId), eq(accountsTable.integrationId, connection.integrationId)));
    evidence.synchronizedAccountCount = local.length;
    // No mappings are manufactured to compensate for an unsynchronized company.
    assert.equal(local.length, 0, "This verification's all-unmapped case requires an unsynchronized sandbox; inspect existing mappings separately if accounts exist.");
    for (const key of periodKeys) {
      if (!reports[key]) continue;
      // Exercise classification on each accepted live period independently.
      // Repeated input is calculator isolation, not a four-period snapshot.
      const snapshot: FinancialSnapshot = { version: 1, month, ...preferences,
        reports: Object.fromEntries(periodKeys.map(p => [p, reports[key]])) as FinancialSnapshot["reports"] };
      const aggregate = aggregateFinancials(snapshot, local, null);
      const checked = evidence.periods[key];
      assert.equal(aggregate.reconciliation[key].difference, checked.nativeNetIncome === null ? null : "0");
      assert.equal(aggregate.reconciliation[key].qboNetIncome, checked.nativeNetIncome);
      assert.equal(aggregate.reconciliation[key].sourceNetIncome, checked.independentNetIncome);
      assert.equal(aggregate.reconciliation[key].mappedNetIncome, "0");
      assert.equal(aggregate.unmapped[key].netAmount, checked.independentNetIncome);
      assert.equal(aggregate.unmapped[key].absoluteAmount, checked.absoluteActivity);
      assert.equal(aggregate.unmapped[key].count, checked.nonzeroAccounts);
      checked.unmapped = aggregate.unmapped[key];
      checked.mappedNetIncome = "0";
      checked.aggregationCheck = "Accepted live period tested independently; no snapshot saved.";
    }
    evidence.status = "passed";
  } catch (error) {
    evidence.status = "stopped";
    evidence.errorCode = error instanceof AccountingError ? error.code : "verification_assertion_failed";
    evidence.stoppedNativeShape = nativeShape;
    if (error instanceof assert.AssertionError) evidence.assertion = error.message;
    // AccountingError contains safe generated messages only; never log raw provider errors.
    if (error instanceof AccountingError && error.code === "account_ids_unavailable") evidence.idFinding = error.message;
    process.exitCode = 1;
  } finally {
    evidence.accountsMappingsAssignmentsSnapshotsUnchanged = JSON.stringify(before) === JSON.stringify(await fingerprint(companyId));
    if (!evidence.accountsMappingsAssignmentsSnapshotsUnchanged) process.exitCode = 1;
    console.log(JSON.stringify(evidence, null, 2));
  }
}
main().catch(() => { console.error("Sandbox verification setup failed; no raw provider or credential details logged."); process.exitCode = 1; })
  .finally(() => pool.end());