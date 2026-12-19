# Monthly QBO financial statements — development review

## Delivered

Reporting → **Financial Statements** opens company-specific P&L / Balance Sheet
views. Users select a reporting month and Cash/Accrual basis; company switching
preserves those selections but drops the previous company's snapshot ID.
Management P&L, Reporting Setup, account mappings and existing QBO routes remain
in place.

GET `/api/companies/{companyId}/statements` accepts `month` (`YYYY-MM`), `basis`
(`Cash`/`Accrual`), `type` (`PROFIT_AND_LOSS`/`BALANCE_SHEET`) and optional
`snapshotId`. It returns saved actuals only. It does not fetch QBO data, rotate
credentials, create templates, or create jobs. Current-source history includes
the latest 100 captures for that company/month/basis/statement. Older captures
remain stored; pagination/archive browsing is a future enhancement.

POST to the same route accepts `{month,basis,type,requestKey}` (UUID key).
An explicit retry adds `jobId`. Clerk identity is verified server-side;
current PostgreSQL OWNER/ADMIN membership, organization, company, integration
and source identity are independently checked. MEMBER is read-only.
The existing mutation wrapper enforces same-origin requests and JSON limits.
Duplicate request keys return saved state instead of executing another fetch.
Retries are deliberate actions, not automatic client resubmissions.

## Approval gate and execution model

**Live retrieval remains disabled by default.** The server requires both
development mode and `CFO_MONTHLY_QBO_APPROVED=true`. This change does not set
that flag. Changing it or performing live sandbox validation requires separate
approval. GET remains available without it. A blocked POST creates no job and
does not access credentials.

After approval, manual POST:

1. Creates an idempotent durable MANUAL job after locked current-authority checks.
2. Uses the existing atomic worker claim/reclaim logic and fresh lease generation.
3. Reads QBO preferences and native reports outside the publication transaction.
4. Normalizes native accounts and reconciles all native controls.
5. Publishes the complete bundle with the existing bounded, fenced SQL worker.

P&L requires **four reports**: selected month, prior month, prior-year same
month, and fiscal YTD. Balance Sheet requires one month-end AS_OF report.
This preserves the installed SQL contract. Each statement type is synchronized
independently; a P&L success is not a claim that Balance Sheet also refreshed.
There is no recurring worker, scheduler, queue infrastructure or live QBO call
activated by installing this code.

## Accuracy and history

Amounts remain exact decimal strings / scaled BigInt, including UI comparison
and formatting; reconciliation differences are not rounded to cents.
P&L reuses the existing native parser, including parent-account de-duplication,
native category subtotal checks and source-header validation. Net income must
equal Income + OtherIncome − COGS − Expenses − OtherExpenses.

Balance Sheet validates native sections/subtotals, total assets and total
liabilities/equity; the account-level equation must also balance. Parent
account amounts exclude descendants. System equity is accepted only for
explicit native `NetIncome` / `RetainedEarnings` markers, never account-name
guessing or balancing plugs. Unsupported un-ID'd rows fail closed.

Every successful refresh appends snapshots/lines through the existing worker.
It does not overwrite snapshots, local accounts, mappings, or legacy
`financial_report_snapshots`. Failed/unsupported/no-data/unreconciled retrievals
never become usable and do not hide last-good statements. An explicit native
NoReportData response is not fabricated into reconciled zero statements.
Saved views require a SUCCEEDED job with the matching attempt/generation.

Existing company-scoped P&L/Balance Sheet mapping labels are read for display
only. Reconciliation uses native QBO categories, not editable management
mappings. Historical native facts are immutable; displayed mapping labels
reflect current setup, not a frozen historical mapping version.

Organization/company/integration/source identity, statement type, basis,
currency, fiscal calendar, dates, stable account IDs and retained source payloads
form the source dimensions for future consolidation/KPIs. No consolidation,
FX conversion, account matching across companies, KPI calculations or scheduled
refreshes are introduced here.

## Failure and transaction policy

Existing worker limits remain: 120-second leases, fresh IDs/increasing
generations, maximum five attempts per new job, exponential retry backoff, and
one running job per company. Retryable provider failures become RETRY_WAIT;
revoked QBO authorization requires reconnect. Invalid or unreconciled bundles
fail rather than succeed. Expired/revoked workers cannot update job state.

Publication uses the existing five-second transaction budget and seven-second
lease reserve. Expiry before final deferred/locked validation rejects the
transaction. Expiry after successful final validation while locks remain held
may commit, as established by the approved worker policy; this is not a
wall-clock COMMIT deadline. An unknown commit is reported as
COMMIT_OUTCOME_UNKNOWN, never automatically retried or marked failed. Read
saved status first. Reusing a request key reads the original job; retrying an
eligible job is a separate explicit action.

Job creation also has statement, lock and idle transaction timeouts; uncertain
commit connections are discarded. Financial publication still uses the
unchanged reviewed PostgresWorkerStore rather than an alternate write path.

## Verification

Run:

```sh
node artifacts/cfo-reporting/scripts/test-monthly-financials.cjs
pnpm --filter @workspace/cfo-reporting run typecheck
```

The **58-test offline suite passes**: native P&L/Balance Sheet normalization,
cash/accrual, exact decimals, malformed/no-data reports, parent accounts,
native reconciliation, source headers, read-only tenant-scoped query contracts,
MEMBER denial, live-call gating, idempotent worker sequencing, retries, failed
refresh preservation, concurrent/stale/expired leases, authorization revocation,
partial-bundle rejection, transaction rollback/unknown commit, existing
native-empty P&L rendering, and workspace/company navigation.

The test process replaces server DB/auth/provider boundaries with explicit
fixtures where needed and blocks outbound fetch/socket connections. These are
**offline tests**, not execution of the new query paths against PostgreSQL and
not actual interactive QBO authorization/retrieval.

TypeScript and `git diff --check` pass. The unauthenticated statements API
returns HTTP 401 through the app proxy. Desktop P&L and mobile Balance Sheet
synthetic previews render successfully. No authenticated end-to-end browser
flow or live QBO report comparison has been performed.

Review without accessing financial data:

- `/financial-statements-preview`
- `/financial-statements-preview?type=BALANCE_SHEET`

These are explicitly synthetic, development-only views. Both mutations and
provider reads are disabled; production returns 404.

## Remaining checks requiring separate approval

1. Validate actual sandbox native Balance Sheet shapes, particularly ID-less
   system-equity rows. Unknown variants intentionally fail closed.
2. Compare fetched statement periods, fiscal calendar, cash/accrual and native
   controls with QBO's own UI. Automated fixtures do not establish that evidence.
3. Exercise the new enqueue/read queries and runtime-role privileges against an
   approved isolated restored database, then an approved development company.
   Existing worker SQL was previously rehearsed; that does not itself prove
   this new application adapter against PostgreSQL.
4. Test authenticated multi-company UI switching and manual synchronization
   with controlled fixtures or an explicitly approved sandbox connection.
5. Review tax/multicurrency/large nested-account variants before expanding parser
   support. Currency is preserved, not converted; different currencies/bases
   are not combined.

**No schema migration, schema push, shared/production data modification,
credential modification, live QBO call, schedule activation or deployment was
performed for this implementation.** The approved combined migration file is
unchanged; SHA-256 remains
`1a070cb0f7b16724fc44deb43574aafcbf754b0a40ce7c9344fcce2647430152`.
