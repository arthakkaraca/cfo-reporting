# Phase 2A — proposed financial statement schema

**Status: REHEARSED IN ISOLATED DEVELOPMENT ONLY. NOT APPLIED TO THE APP.**

**Rehearsal update:** The originally approved proposal was tested only in an
isolated development clone, and a sealing bypass was found. The user separately
approved the corrected exact SQL for another isolated rehearsal. All 93 behavior
checks and 13 concurrency/interruption checks now pass; see
`phase-2a-schema-rehearsal-results.md`. The application schema is unchanged.
Schema push is guarded because the active declarations do not own the proposed
domains and triggers; application migration and publishing are not approved.

**Distinct historical evidence and alternative correction:** the original-hash
rehearsal finding is retained in `docs/phase-2a-rehearsal-results.md`. A separate
alternative correction in
`docs/sql/phase-2a-financial-statements.corrected.proposed.sql` and
`docs/phase-2a-corrected-schema-review.md` uses bounded line ordinals and a
parent-count FK pin. Its separately approved exact DDL body passed a private
PostgreSQL rehearsal without connecting to any shared database; see
`docs/phase-2a-corrected-rehearsal-results.md`. That evidence uses an offline
synthetic baseline and records worker-policy and Drizzle integration gates.
It is distinct from this task's statement-count-guard proposal and its
development-catalog/data rehearsal. Do not conflate their hashes, approvals,
isolation methods or results, and do not execute both alternative proposals.

The historical preparation/validation account below describes the original
review package, not clearance of the amended proposal.

## What was done

Prepared `docs/sql/phase-2a-financial-statements.proposed.sql` and this review
package. The subsequently approved Phase 2A also implements authorization
hardening in development: read-only MEMBER template access, observational QBO
status reads, independently scoped financial connection identity, and
operator-designated first-owner bootstrap. See
`docs/phase-2a-authorization-results.md` for verification and compatibility.

No Drizzle schema declarations, dependencies, credentials, migration-runner
files, or existing table definitions changed. Only test-owned synthetic
development fixtures are written during regression tests and then removed.
Production was not accessed. The proposed SQL has not been applied to the
application schema. Both the original and subsequently approved amendment were
rehearsed only in explicitly approved, disposable development clones.

## Recommended storage model

Keep `financial_report_snapshots` and its version-1 four-period P&L payloads
unchanged. Add four tables:

| Table | Meaning |
|---|---|
| `financial_sync_schedules` | Disabled-by-default, explicit Company/statement grants and UTC schedule settings |
| `financial_sync_jobs` | Company/month/statement work, captured requester, idempotency, pinned basis and source, retry/lease state |
| `financial_statement_snapshots` | Immutable native-source statement/period revisions and full JSON report evidence |
| `financial_statement_lines` | Immutable account, system, and native reconciliation-control rows |

Existing `sync_runs` records execution attempts under a new text sync type,
`QBO_FINANCIAL_STATEMENTS`. Existing enum values need no alteration.

### Why separate canonical storage

Existing readers treat the latest matching legacy payload as a P&L bundle.
Writing Balance Sheets into that table could break those readers or silently
change their meaning. New storage permits explicit statement/period dimensions
while old reports remain available. This is not a replacement general ledger
or a redesign of Company/Integration ownership.

Future shared ingestion should atomically publish validated P&L canonical rows
and the compatible legacy four-period bundle from the same provider responses.
Balance Sheets use their separate typed records. No automatic copy, conversion,
deletion, or backfill of existing snapshots is included in this migration.

## Accounting semantics for review

### Periods

- `MONTHLY` is a P&L flow from the first through the last calendar day.
- `FISCAL_YTD` is a P&L flow from the captured QBO fiscal-year start through the
  selected month-end. It is not another monthly fact and must not be summed
  together with monthly facts.
- `AS_OF` is a Balance Sheet stock at month-end; its canonical `period_start` is
  NULL. A native header's start date does not turn it into monthly movement.
- `requested_month` records the job's anchor. `period_month` records the actual
  source period, including prior-month/prior-year comparisons. Jobs retain the
  current 1900–2199 request range; comparison facts allow 1899 so the earliest
  supported request can retain its prior-year source period.
- Multiple source revisions are intentional. Select the latest usable revision
  **within exact source, statement, period kind, month, basis and currency**.
  Never sum revisions or month-end balances across months.

### Basis, currency, precision

- Cash and Accrual are distinct dimensions, not interchangeable revisions.
  A preference-following job resolves its basis once; retries cannot change it.
- Currency is the native report currency, not necessarily a foreign-currency
  account's denomination. The three-letter shape is checked; actual supported
  currency validation remains an adapter responsibility.
- Source amounts retain up to eight fractional places and sixteen integer
  places, matching the current exact-decimal parser.
- A numeric domain rejects excess precision instead of silently rounding input
  as `numeric(24,8)` can. Calculated controls have a wider bound for diagnosing
  unreconciled sums. Finite bounds reject NaN and infinities.
- No currency conversion, presentation currency, ownership percentage,
  elimination entry, or consolidation adjustment is stored as native source.

### Accounts, system rows, and controls

- `ACCOUNT`: stable QBO account ID plus its native own-account amount. Parent
  inclusive totals must not be loaded again as account activity.
- `SYSTEM`: verified QBO-generated Balance Sheet equity amounts without real
  account IDs, such as supported native current-year earnings rows. It is not
  permission to invent IDs or infer accounts by name.
- `CONTROL`: a native monetary total and independently calculated amount.
  SQL generates their difference.
- P&L requires `PL_NET_INCOME`; Balance Sheet requires `BS_TOTAL_ASSETS` and
  `BS_LIABILITIES_EQUITY` and a balanced equation. Additional native category
  controls are retained when supplied.
- Snapshot sealing checks basic required controls and totals. The parser must
  additionally validate native header dates, identity, currency, basis, parent
  rollups, system-row meaning, and all available category controls.
- Rows do not reference mutable current COA records. Resolve current mappings
  using Company + Integration + QBO account ID; retain unmapped/source-only
  accounts. Financial ingestion must never change COA accounts or mappings.

### Quality and history

Only `RECONCILED` and explicitly validated `NO_ACTIVITY` revisions are usable.
`NO_ACTIVITY` requires a native no-data signal; missing native monetary totals
remain NULL, not invented zeros or exact reconciliation.

`UNRECONCILED` and `UNSUPPORTED` candidates are retained but excluded from the
usable-history index/query. They never replace the latest usable statement.
The index is not itself a selection policy: readers must filter these statuses.

An unsupported JSON report can retain requested-period context with NULL native
currency/generated time rather than inventing header values. Non-JSON/HTTP
failures are sanitized job errors, not fabricated statement snapshots.
`source_environment` is explicitly `QBO_SANDBOX`; provider minor version is
captured (current default 75). Production ingestion requires separate review
of the adapter and environment-scoped source/job/history identity; simply
allowing another environment value is not sufficient.

This is **native financial source history**. Exact historical management-report
presentation would additionally require a frozen mapping/template manifest,
which is not included. Current mappings remain the existing display policy.

## Database integrity design

1. All tables retain explicit firm and Company scope. Composite foreign keys
   reject cross-firm Companies, wrong-Company Integrations, wrong providers,
   wrong-scope schedules/jobs, and wrong-scope snapshot lines.
2. No foreign key binds historical snapshots to a mutable live connection row.
   Source hash and Integration are pinned; publication checks the current QBO
   source. Later reconnection/revocation cannot erase historical evidence.
3. Lease generation and token are checked under a job-row lock when opening
   publication. The requester must still be OWNER/ADMIN; the membership row is
   briefly locked against concurrent revocation. Publication uses the existing
   realm advisory lock namespace, then Company/connection row locks, and rechecks
   identity/lease. A busy realm fails fast for retry instead of holding a long
   transaction. Publish one Company/job per transaction.
4. There is **no permanent FK to membership**, so deleting/revoking membership
   is not blocked by historical jobs. References to application user IDs
   restrict physical deletion; user retention/anonymization remains a policy.
5. Each snapshot's execution run must match Company, Integration, requester and
   financial sync type. Existing account sync cannot be mislabeled as finance.
6. Snapshot and line UPDATE/DELETE are blocked. Lines may be inserted only in
    the snapshot's creation transaction; deferred sealing verifies completeness.
    The original parent-only seal has an early-flush gap. The corrected,
    unexecuted draft adds immediate bounded/unique ordinals pinned to the
    immutable parent count to prevent late same-transaction lines.
7. No cascading deletes are introduced. Failed ingestion rolls back its
   transaction; deleting a Company/Integration with history is restricted.
8. Duplicate account IDs and duplicate controls per snapshot are rejected.
   Per-attempt period uniqueness prevents a retried publish overwriting history.
9. A partial unique index allows one running financial job per Company. An
   expired running job must be reclaimed or moved out of RUNNING before another
   can claim that Company. Manual legacy refresh must join this coordinator.
10. Request keys deduplicate user requests; schedule-cycle keys separately
    deduplicate each target month generated by one scheduler cycle.

The canonical JSONB hash is calculated by an INSERT trigger. It is **not** a
wire-byte hash, Intuit signature, proof of authorization, or tamper-proof audit.
PostgreSQL 16 marks `convert_to()` STABLE, so this expression is not proposed as
an immutable generated column.

Database owners can disable triggers or TRUNCATE tables. Restricted runtime
roles, RLS, privileged audit/retention procedures, and backups require separate
review; none are silently changed here. The app must still derive Clerk-backed
firm membership and scope every read. SQL cannot authenticate a browser user.

## Consolidation boundary

The dimensions preserve the source evidence needed for later consolidation but
**do not implement consolidation readiness by themselves**. Later work needs
effective-dated group membership/ownership, group account mappings, functional
and presentation currencies, rate policies, intercompany counterparties,
eliminations, noncontrolling interests, and controlled adjustment versions.
Those should remain separate from native-source statement rows.

Queries must first choose one revision for each legal entity/source/period and
matching basis/currency. Adding Company totals alone is not consolidation;
YTD/monthly facts and Balance Sheet stocks must never be mixed indiscriminately.

## Schedule/worker decisions

- Defaults: disabled; UTC; day 2 at 06:00; one-month lookback. These are proposed
  settings for review, not activated schedules.
- Lookback is bounded at 24 months per cycle. Larger backfills should be
  explicitly chunked. The UI/API also needs bounded Company/job request limits.
- A disabled schedule prevents new dispatch, not automatic cancellation of
  in-flight work. Cancellation must explicitly change the job state.
- A schedule must be reauthorized if its owner loses membership/manager rights.
- Scheduled jobs must reference their actual schedule authorizer, not an
  unrelated user. To change that authority or a historical source pin after
  jobs exist, disable the old schedule and create a new grant.
- The worker must maintain leases, recheck authorization before provider reads,
  and coordinate existing manual refreshes. Enums/checks do not implement the
  complete queue transition or scheduler calendar algorithms.
- No financial background process, scheduler, new sync routes, or job UI are
  implemented in Phase 2A.
- Drizzle declarations intentionally remain unchanged until execution approval.
  Before an approved migration is applied, prepare matching domain/table
  declarations and review the generated diff. Do not apply the SQL and then run
  schema push against the old declarations: it could propose dropping the new
  tables or replacing their exact numeric domains.

## Validation completed versus pending

**Completed before the approved rehearsal:**

- Confirmed development PostgreSQL 16 / UTF-8 and the referenced existing
  primary/composite unique keys from `pg_catalog`.
- Confirmed existing QBO/provider and statement type definitions in source.
- Confirmed the proposed four tables are not existing application tables.
- Inspected FK column order and all new-table parent-before-child dependencies.
- Static package checks: proposal-only transaction guard and ROLLBACK; no
  existing-table ALTER/DROP, migrations, auto-start hooks, or schema declarations.
- The package has 35 lexically balanced statements, four proposed tables and
  ten ordered composite FK targets checked against existing/proposed unique
  keys. This is not PostgreSQL syntax or PL/pgSQL compilation.

**Subsequently completed under rehearsal-only approval:**

- Ordered PostgreSQL DDL compilation in an exact development clone.
- Thirty-one interrupted-migration boundaries with per-statement legacy row,
  column, constraint/index definition and OID preservation.
- Positive/negative statement/precision/scope/quality/lease/immutability fixtures,
  two-client publication locking and cross-transaction insertion rejection.
- Full cleanup and unchanged public application data/schema verification.
- **One integrity failure reproduced:** early constraint flushing permits
  extra same-transaction lines to commit. Results: 18 passed, 1 failed.
  The approved SQL remains unchanged and is not ready for application.

**Still pending; fresh review/approval required:**

- The early-sealing correction has now passed its separately approved private
  PostgreSQL rehearsal; see `docs/phase-2a-corrected-rehearsal-results.md`.
  Worker lease-policy decisions and matching Drizzle declarations remain pending.
- Any application-schema migration or matching Drizzle declaration changes.
- Normalizer/adapter integration, new-schema-to-legacy integration regression,
  queue tests and signed-in browser tests.
- Two real Intuit sandbox authorizations and UI/API reconciliation.

No application migration, production catalog/data access or financial provider
calls were performed. See the rehearsal report for exact scope and evidence.

## Decisions requested before execution

1. Approve separate canonical storage with legacy snapshots retained unchanged?
2. Approve native-source history only, or also require frozen management mappings?
3. Approve the precision bounds and reject-rather-than-round policy?
4. Approve the Balance Sheet system-row/control model, subject to native fixtures?
5. Approve append-only retention and restricted physical deletion, including
   separate future privacy/retention and privileged test-cleanup procedures?
6. Approve the disabled UTC schedule defaults and historical lookback limits?
7. Request changes to the draft before a separately approved schema rehearsal?

Approval of this design is not authorization to run it or publish. A subsequent
execution-ready migration, rehearsal plan and explicit development execution
approval are required. Production changes remain out of scope.
