# QBO financial actuals and Management P&L — Phase 1

## Scope and validation status

This adds read-only sandbox P&L reports without changing Chart of Accounts sync, OAuth, account mappings, or the existing tenant-isolation architecture. Production data and publishing are not part of implementation/testing.

Financial parser/aggregation/service regression uses synthetic development fixtures and mocked QBO responses. Typecheck and production build pass. Existing account-sync, statement-aware mapping, integration-isolation, and OAuth persistence/concurrency regressions also pass. Static-security and privacy-dataflow scanners report no findings. Dependency audit reports one **existing high-severity** `braces@3.0.3` stack-exhaustion advisory (`GHSA-vfj7-8cjw-p6xm`), through the shared API server's `http-proxy-middleware → micromatch` and the design sandbox's `fast-glob → micromatch`. This feature adds no packages and does not change those paths. Review that dependency warning separately before publishing; the security audit is not clean.

Subsequent dependency review: no patched release is available as of 2026-10-03. The two consuming paths now explicitly bypass glob matching in the Clerk proxy and disable brace expansion in sandbox discovery, with sentinel regressions proving the vulnerable engines are not called. The dependency warning remains visible. See [the mitigation and remaining-exposure assessment](dependency-security.md); no publication was performed.

The signed-in browser journey also passes: Company picker/navigation, all four columns and reconciliations, source-total expansion, mapped/unmapped activity, month selection and reload persistence, explicit unfetched state, failed-refresh preservation, MEMBER cached access and POST denial, foreign-Company denial, and desktop/mobile scrolling. Browser refresh errors were intercepted, not sent to QBO. All test-owned application/database fixtures and the synthetic development Clerk identity were removed and verified absent.

Mocked reports and official API documentation established the supported ID-bearing shape. **Live development sandbox verification on 2026-10-03 confirmed populated report IDs, parent rollups, unmapped contributions, and exact-zero reconciliation, but found a blocking no-data response incompatibility.** Native `NoReportData=true` reports can contain only the Account column, with no monetary cells. The parser currently rejects these reports as `unsupported_financial_report`; neither selected four-period set can complete a refresh. See [live sandbox evidence](qbo-sandbox-verification.md). Production readiness is not approved. No name matching or no-data normalization workaround was introduced.

## 1. Exact QBO endpoints

All financial data requests are server-side GETs:

- `https://sandbox-quickbooks.api.intuit.com/v3/company/{realmId}/preferences?minorversion=75`
- `https://sandbox-quickbooks.api.intuit.com/v3/company/{realmId}/reports/ProfitAndLoss?start_date=YYYY-MM-DD&end_date=YYYY-MM-DD&accounting_method=Cash|Accrual&summarize_column_by=Total&minorversion=75`

Preferences provides `ReportPrefs.ReportBasis` and `AccountingInfoPrefs.FirstMonthOfFiscalYear`. One refresh retrieves Preferences and four native P&L reports. A rejected access token is refreshed once using the existing encrypted token store and locks; the existing OAuth token endpoint may receive its normal POST. **No QuickBooks accounting data is created, posted, modified, or deleted.** No new OAuth scopes or credential stores are introduced.

Official references:
- https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/profitandloss
- https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/preferences

## 2. Account IDs and normalization

The documented financial report shape supplies account IDs in `Data.ColData[0].id` and in account-parent `Section.Header.ColData[0].id`. The parser preserves those IDs. Organizational section labels and calculated summaries are not matched as accounts.

For an account parent with descendants, the native Summary includes descendant amounts. Parent **own** activity is Summary minus recursively extracted descendants. An explicitly supplied parent-header amount must agree; inconsistent rollups fail, rather than double count.

Missing account IDs, duplicate IDs, unsupported columns/rows, inconsistent category subtotals, unexpected basis/dates/currency, and unsupported numeric representations fail closed. No account-name matching, guessed identity, transaction query, or automatic repair is used.

## 3. Matching and classification

Lookup is the authorized Company's synchronized account with the same QBO account ID, restricted to its current Integration. Browser-supplied Organization, user, realm, or basis overrides are not accepted. Missing synchronized IDs are shown as unsynchronized and retained as unmapped source activity. Account names are labels only.

Only statement-eligible P&L accounts mapped to DETAIL lines in the current assigned P&L template enter the management report. Existing incompatible mappings remain stored unchanged and receive diagnostic issues. Inactive/missing synchronized accounts retain their historical source flags. Synchronized zero-activity P&L accounts remain in the diagnostic view.

Unmapped activity is displayed by period as account count with nonzero activity, signed **net-income contribution**, and absolute raw activity amount. This avoids treating expense amounts as income and exposes cancellation of positive/negative activity. Each unmapped account and its actuals remain in the diagnostic table.

## 4. Architecture decision and cache

Three options were considered before the schema was added:

1. Fetch on every page view: rejected because members must not initiate QBO refresh, report availability would depend on provider uptime, and a comparison could silently change.
2. Immutable source snapshots: **selected** for stable/auditable four-period reports and atomic failure preservation.
3. Normalized account-period balances: deferred; basis, range, fiscal dates, provider identity, refresh version, and original reconciliation evidence would need additional modeling without yet supporting transaction drill-down.

The new `financial_report_snapshots` table stores versioned JSONB source snapshots, with **decimal strings**, not JSON accounting numbers. Metadata scopes them to Company, Organization, Integration, hashed realm identity, selected month, initiator, and fetched time. Payload retains all four native reports' normalized ID-bearing account activity, native totals, period dates, accounting basis, currency, source-generated timestamp, and explicit no-report-data state. It is a structured source snapshot, not the full unmodified upstream JSON.

Refreshes serialize by Company. A snapshot is inserted only after all four reports have passed validation and a locked connection check confirms the same Integration/realm. A failed request preserves the last complete snapshot; it does not insert partial data. Viewing pages reads the latest matching saved snapshot without token refresh or provider calls. Current account metadata/mappings are applied at viewing time. There is no automatic TTL refresh or snapshot deletion.

This can support later scheduled refresh and independent reporting consumers. Balance Sheet, transactions/drill-down, cash flow, budgets, and forecasts require their own source models; they are not implemented here.

## 5. Periods and management calculations

- Current: selected calendar month.
- Prior month: immediately preceding calendar month, including year rollover.
- Prior year: same calendar month one year earlier, including leap-year month length.
- YTD: company's QBO fiscal-year start through selected month end.
- Default: last completed month in UTC; selected month persists in the page URL.

All accounting arithmetic uses scaled BigInt at eight decimal places. Native monetary report cells must be strings (blank is zero). Precision is never silently rounded. Percentages use explicit integer rounding to two decimal places; zero revenue yields `n/a`.

Supported structural totals operate on **mapped accounts' native QBO categories**, not names or presumed section types:

- Total Revenue = Income.
- Total Cost of Goods Sold = COGS.
- Gross Profit = Income − COGS.
- Gross Profit % = Gross Profit / Income × 100.
- Total Operating Expenses = Expenses.
- Operating Income = Gross Profit − Expenses.
- EBITDA = Operating Income + identified operating D&A.
- EBITDA % = EBITDA / Income × 100.
- Other Income / Expense = OtherIncome − OtherExpenses.
- Net Income = Income − COGS − Expenses + OtherIncome − OtherExpenses.

D&A identification is limited to native Depreciation/Amortization subtype or the dedicated Depreciation & Amortization mapping line, and operating Expenses category only. This is **not full adjusted EBITDA** and does not identify interest/tax/add-backs outside that definition. Virtual percentage rows are displayed without writing existing templates. Unsupported custom calculated formulas yield no value rather than an invented formula; generic section SUBTOTAL lines sum their section's DETAIL values.

## 6. Independent reconciliation

For each period independently:

```
source net income = sum(Income + OtherIncome − COGS − Expenses − OtherExpenses)
difference = source net income − native QBO NetIncome summary
```

The source sum includes **every** extracted account, mapped or unmapped. The view displays native QBO Net Income, source net income before classification, exact difference, mapped contribution, unmapped contribution, and expandable native source totals. Exactly zero shows Reconciled; nonzero is visibly Not reconciled. Missing mappings affect management presentation, never hide source reconciliation.

## 7. Migration proposal

Development has the additive table. Production is untouched. The schema-only inspection test confirms exactly **five additive SQL statements**, with every pre-existing table definition unchanged:

1. Create `financial_report_snapshots`, including its new UUID primary key.
2. Add initiator → user FK.
3. Add `(company_id, organization_id)` → Company's authorized organization FK.
4. Add `(integration_id, company_id)` → Integration's Company FK.
5. Add Company/month/fetched-time lookup index.

No existing primary keys, mappings, assignments, accounts, enums, or OAuth tables are altered or migrated. Development inspection confirms all new FKs validated and original P&L primary keys preserved. There is no startup/build DDL, production migration runner, or data backfill.

Use normal schema validation/Publish workflow when separately approved. Before recommending Publish, follow the existing project's exact production-schema/data clone rehearsal requirement and review the actual platform-generated diff. Do not bypass validation or publish automatically.

## Development verification

See the commands in `replit.md`. Financial regression covers exact decimals, rollover/leap/fiscal periods and exact requested ranges, ID matching with duplicate names, parent rollups, negative/zero accounts, unmapped activity, all-period reconciliation, basis/currency guards, no partial snapshots after failure, MEMBER denial, Company/Organization isolation, cross-organization FK rejection, existing 401 token refresh, concurrent refresh exclusion, and reconnect-during-refresh rejection/cached-realm isolation. Fixtures are removed in `finally`; provider responses are mocked. Existing accounting/statement/OAuth/integration regressions remain separate.

## Known limitations

- Four provider requests are not one point-in-time accounting export. Each is reconciled to its own native report.
- The parser intentionally supports only the uncustomized two-column `summarize_column_by=Total` P&L shape with reliable IDs.
- Source rows/precision outside that supported shape stop refresh; no fallback names or approximate arithmetic.
- The snapshot is immutable; presentation uses current mappings/account metadata.
- There is no transaction detail, Budget, Balance Sheet actuals, journal posting, or additional commerce provider synchronization.
- Live sandbox verification found an unsupported one-column no-data shape. Fix and revalidate this deliberately before relying on reports in production. Populated reports passed their native API comparisons; native QuickBooks web-UI comparison and mixed mapped/unmapped live-company verification remain outside the completed read-only evidence.
