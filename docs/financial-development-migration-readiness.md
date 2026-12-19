# Financial schema — read-only development compatibility assessment

## Verdict

**Structurally compatible with the inspected development catalog. No missing
dependency, conflicting proposed object name, material legacy-schema drift, or
existing integrity violation was found in the checks below.**

**Not authorized for execution.** Backup/recovery verification, an agreed
migration audit mechanism, exact execution-candidate review, destination
confirmation and separate application approval remain gates.

This assessment concerns the Replit-managed **development** database selected
explicitly through the development SQL interface. It does not assess production
or any alternative externally configured database endpoint. A future executor
must confirm it targets this same approved database.

Last metadata observation: **2026-10-31 01:33:09 UTC**
(2026-10-30 evening in America/Chicago). Observations are point-in-time and must
be rechecked immediately before any approved migration.

## What was and was not executed

Five read-only query groups inspected metadata and returned aggregate counts.
The first was a single catalog-only SELECT; its session default was read-write,
but no modifying statement was submitted. The four subsequent groups explicitly
used:

```sql
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '15s';
-- Metadata SELECTs / aggregate integrity SELECTs only.
COMMIT;
```

`transaction_read_only = on` was confirmed in those groups. Groups used separate
read snapshots; this was not a write freeze or one global snapshot.

No DDL, DML, migration, schema push, user trigger invocation, application startup,
live QBO request, schedule activation, production access, publishing or deployment
was performed. No trigger was installed or tested on this shared database.
PostgreSQL reported no errors for these assessment queries.

No token values, realm IDs, user identifiers, company names, account details,
amounts or financial payloads were returned. Realm/source comparisons and payload
shape checks ran server-side and returned counts only.

Only this report and ignored generated evidence were prepared. Application
source, Drizzle declarations, SQL proposals and configuration were not changed.

## Actual catalog inventory

| Item | Observation |
|---|---|
| PostgreSQL | 16.10, same version as the isolated rehearsal |
| Application schema | `public`; no additional non-system schema |
| Legacy tables | 18 |
| Columns | 133 |
| Constraints | 71: 18 PKs, 37 FKs, 15 unique constraints, 1 CHECK |
| Indexes | 39: 18 PK, 15 unique-constraint, 6 standalone indexes |
| Enum types | 6 |
| Existing financial domains | None |
| Public user functions / user table triggers | None |
| Event triggers | None |
| Invalid/unready indexes | 0 |
| Unvalidated public constraints | 0 |
| RLS on application tables | Disabled, matching the approved membership architecture |
| Installed extension | `plpgsql` 1.0 |
| Inspection privileges | Superuser; owns all 18 tables; public schema USAGE/CREATE and referenced-table REFERENCES privileges available |
| PUBLIC write grants on existing tables | None observed |
| Custom default ACL entries | None |
| Session replication role | `origin` |
| Concurrent activity at observation | 0 other active transactions, 0 waiting dependency-table locks, 0 prepared transactions |

Table inventory:

```text
account_mappings                  account_source_events
accounts                          balance_sheet_account_mappings
companies                         company_balance_sheet_templates
company_report_templates          financial_report_snapshots
integrations                      organization_memberships
organizations                     qbo_connections
qbo_oauth_states                  report_lines
report_sections                   report_templates
sync_runs                         users
```

Enums: `integration_provider`, `membership_role`, `qbo_connection_status`,
`report_line_kind`, `statement_report_type`, `sync_run_status`.

### Migration history

No Drizzle schema, database migration-journal relation or relation matching
migration naming conventions exists in the inspected catalog. The 18 observed
tables are application tables, not a migration audit journal. No conventional
repository migration directory was found under `lib/db`.

This does **not** prove that historical DDL was never applied: the required legacy
objects are present. It means the database supplies no inspected journal from
which to reconstruct who applied each change, its checksum, or its execution
order. External/manual migration records were not verified.

Before execution, agree on a durable audit mechanism recording the database
target, approved proposal and execution hashes, operator, timestamps and
transaction outcome. Any new journal table or runner would itself require a
separately reviewed change; none was created here.

## Comparison with repository and proposal assumptions

The current legacy Drizzle declarations were serialized **offline**, excluding
the four pending Phase 2 tables. No generated comparison SQL was executed.

Compared with the actual catalog:

- All 18 legacy tables and 133 column types/nullability/defaults match.
- All 18 primary keys, 37 ordered foreign keys and 15 immediate unique keys
  match the checked declarations, including referenced columns and FK actions.
- All six standalone index names, key order and uniqueness match; indexes are
  valid and ready.
- All six enum label sets/order match.
- The sole existing CHECK remains the QBO provider restriction.
- Two type-display differences are formatting only:
  `numeric(24,8)` versus Drizzle's `numeric(24, 8)` on the two legacy account
  balance columns. There is no precision/scale difference or proposed conversion.
- No other legacy functions/triggers or event triggers can unexpectedly intercept
  the proposed DDL or existing writes.

### Required external keys

All are present, validated and non-deferrable with the required ordered columns:

| Referenced table/key | Status |
|---|---|
| `companies(id, organization_id)` | PASS |
| `integrations(id, company_id, provider)` | PASS |
| `integrations(id, company_id)` | PASS |
| `sync_runs(id, company_id)` | PASS |
| `users(id)` | PASS |

Required labels include `QUICKBOOKS_ONLINE`, `PROFIT_AND_LOSS`,
`BALANCE_SHEET`, OWNER/ADMIN membership roles and existing sync-run status labels;
all are present.

The built-in `gen_random_uuid()`, `sha256(bytea)`, `pg_current_xact_id()`,
`xid8` and `hashtextextended(text,bigint)` dependencies exist. PL/pgSQL is available.
No `pgcrypto` installation or additional extension is needed.

### Object-name conflicts and scope of changes

No name conflict was found for the proposals' 34 explicit CREATE objects:

- 2 domains
- 4 tables
- 13 indexes
- 7 functions
- 6 ordinary triggers and 2 deferred constraint triggers

The four proposed table row types, domain/array type names, four implicit PK
index names and seven named unique-constraint index names were also checked
against the actual namespaces; no conflict was found.

The four pending tables and all financial functions/triggers remain **absent**.
The worker proposal must follow the corrected base proposal. Neither proposal is
an idempotent rerunnable script.

Neither proposal alters, drops, renames, backfills or converts an existing
application table or column. They create empty new tables, keys, domains and
triggers; they do not rewrite QBO credentials, mappings or legacy report payloads.
Existing referenced keys do not need to be rebuilt or replaced.

## Data compatibility and integrity

### Actual row counts

| Table group | Count |
|---|---:|
| Organizations | 1 |
| Users | 1 |
| Firm memberships | 1 |
| Companies | 3 |
| Integrations | 0 |
| QBO connections / OAuth states | 0 / 0 |
| Accounts / source events / sync runs | 0 / 0 / 0 |
| Reporting templates / sections / lines | 0 / 0 / 0 |
| Company P&L / Balance Sheet template links | 0 / 0 |
| P&L / Balance Sheet mappings | 0 / 0 |
| Legacy financial snapshots | 0 |

**Important limitation:** there are no populated QBO, mapping or financial-history
rows in this development database. Their structural compatibility passes, but
their zero anomaly counts do not prove preservation of real populated history,
token decryptability, account eligibility or statement accuracy. No connections
were created to fill this gap.

### Aggregate integrity checks — all 23 returned zero

| Check | Violations |
|---|---:|
| Company without organization | 0 |
| Integration without company | 0 |
| QBO integration/company/provider mismatch | 0 |
| Blank QBO realm | 0 |
| Duplicate QBO realm groups | 0 |
| Orphaned firm memberships | 0 |
| Firm without OWNER | 0 |
| Account/integration company mismatch | 0 |
| Account/parent company mismatch | 0 |
| Duplicate company/QBO-account groups | 0 |
| P&L mapping account/company/template/line mismatch | 0 |
| Balance Sheet mapping scope mismatch | 0 |
| P&L template organization/statement mismatch | 0 |
| Balance Sheet template organization/statement mismatch | 0 |
| Mapping to non-DETAIL line | 0 |
| Legacy snapshot company/organization/integration/user mismatch | 0 |
| Legacy snapshot malformed source hash | 0 |
| Legacy snapshot malformed month | 0 |
| Legacy snapshot non-object payload | 0 |
| Legacy snapshot differing from current source identity | 0 |
| Sync-run integration/company mismatch | 0 |
| Source-event account/company mismatch | 0 |
| Source-event sync-run/company mismatch | 0 |

A historical source mismatch, if present later, can be legitimate retained history
after reconnect and must not be automatically deleted. Likewise, historical
statement-ineligible mappings must not be silently remapped. No data repair was
needed, proposed as an execution prerequisite, or performed here.

## Exact original SQL hashes

Both hashes were verified before assessment and again at delivery. Original
proposal contents are unchanged:

```text
docs/sql/phase-2a-financial-statements.corrected.proposed.sql
9aa325a67d3ca5d36ec3aab748be67b631571436e0fcc25d097e8165fe9f8ed0

docs/sql/financial-worker-safety.proposed.sql
058f36d525b3a8967d44b6b2856f894911430b5a21bdba34bb83834e32d5f1ad
```

Both remain deliberately blocked proposals ending in ROLLBACK, not executable
shared-database migrations.

## Readiness gates and residual risks

| Area | Assessment / required control |
|---|---|
| SQL catalog prerequisites | PASS at observation; rerun just before execution |
| Populated historical compatibility | NOT DEMONSTRATED in this empty-history development database; prior synthetic rehearsal is complementary, not real-history proof |
| Migration history | GAP: agree on durable recording/baselining before applying anything |
| Backup and restore | NOT VERIFIED or performed; require a protected recoverable snapshot/backup and known restore procedure |
| Exact execution candidate | NOT PREPARED here; must be separately reviewed and hash-pinned |
| Destination identity | Future executor must confirm the same explicitly approved development target; no alternate endpoint/production assessment |
| Privileges | Inspection superuser can create objects but does not prove least-privilege execution; owner/superuser can bypass triggers/TRUNCATE |
| Existing legacy immutability | No legacy snapshot trigger exists; new append-only protections apply only to new tables, not retroactively to `financial_report_snapshots` |
| Locking | New FK definitions acquire locks on referenced existing tables and can briefly block legacy writes; current zero contention is not a future guarantee |
| Retry after ambiguous DDL COMMIT | Do not blindly rerun non-idempotent CREATEs; inspect durable catalog and recorded outcome |
| Drizzle | Push remains disabled; domains/functions/triggers require canonical SQL, not serializer-generated diffs |
| Accounting source support | New schema is explicitly `QBO_SANDBOX`-only; real QBO production-source support requires a separate reviewed change |
| Reporting continuity | Legacy retrieval and Management P&L remain unchanged; no new reader/writer is activated by schema installation |
| Future deletion workflows | Once new rows exist, RESTRICT FKs intentionally block referenced user/company/integration/run deletion; do not bypass them to satisfy cleanup |
| Financial correctness | Catalog checks prove no arithmetic or native QBO reconciliation; future normalization and accounting acceptance remain separate |
| Worker lease expiry | Preserve the rehearsed final-validation policy; not a strict wall-clock final-COMMIT deadline |

There is no observed SQL blocker that justifies modifying either approved
proposal. The remaining execution gates concern recovery, controlled application
and coverage—not an authorized mandate to change the SQL.

## Rollback and recovery strategy — plan only

1. **Before execution:** obtain an approved secure backup/snapshot and verify how
   to restore to an isolated target. Preserve legacy catalog definitions and
   approved original/execution checksums. Backup evidence and restored data must
   remain protected; no sensitive rows belong in repository reports.
2. **Prefer one reviewed transaction for the complete base-plus-worker
   installation.** A future execution candidate must remove only review blockers,
   reconcile transaction wrappers and retain approved DDL/timeout semantics.
   That combined candidate needs its own checksum/review. Do not run nested
   BEGIN/COMMIT wrappers or the incomplete Drizzle comparison SQL.
3. **Failure before successful COMMIT:** use the execution connection's ROLLBACK
   and verify original objects/constraints remain intact. Transactional CREATEs
   should leave no partial installation. Preserve the actual error and outcome.
4. **Lost COMMIT acknowledgement:** assume neither success nor failure. Reconnect
   read-only to the approved target and inspect all expected objects and audit
   evidence before any retry.
5. **If separately approved base/worker transactions are used:** base success plus
   worker failure is a partial installation state. Keep workers disabled and
   inspect it; do not rerun base CREATEs or automatically drop it.
6. **After commit, while inactive and empty:** prefer leaving the additive schema
   installed while investigating. Any uninstall still requires separate approval.
   Do not supply or execute an automatic destructive down migration.
7. **After financial history exists:** stop/disable affected writers under separate
   approval and use reviewed forward repair or restore into an isolated target.
   Reconcile post-backup writes before any restore affecting the shared database.
   Never DROP history tables, CASCADE dependencies, delete new revisions or
   restore over unrelated newer application data merely to undo schema changes.

No backup, restore, ROLLBACK of application work, repair or uninstall was executed.

## Future execution checklist — requires separate approval

- [ ] Confirm the intended development target and recheck both original hashes.
- [ ] Refresh catalog conflicts, required keys, aggregate integrity and lock/activity checks.
- [ ] Resolve the missing migration-audit mechanism without guessing past history.
- [ ] Verify protected backup/snapshot and an isolated restore procedure.
- [ ] Review populated-history coverage limitations and explicitly accept development-only scope.
- [ ] Choose the execution role; verify required privileges without unnecessary superuser use.
- [ ] Prepare/review the exact base-plus-worker execution candidate and its new checksum.
- [ ] Preserve both original proposals and keep all workers/schedules disabled.
- [ ] Approve applying that exact candidate to that exact development database.
- [ ] Use error-stop execution and one bounded transaction where feasible; do not use schema push.
- [ ] Record outcome/checksum; handle ambiguous COMMIT through read-only inspection, not blind retry.
- [ ] Inspect all new domains, keys, generated expressions, xid8 fields, functions and enabled triggers.
- [ ] Compare pre/post legacy metadata and protected data fingerprints/counts using separately approved checks.
- [ ] Confirm existing pages remain on their legacy paths and no workers or enabled schedules were created.
- [ ] Review results; worker activation, live QBO, publishing and production work require separate approval.

## Evidence

Ignored directory: `generated-artifacts/financial-dev-readiness/`

- `catalog.json`: actual metadata inventory; no application row data.
- `repository-baseline.json`: offline legacy Drizzle serialization.
- `comparison.json`: keys, namespace checks and formatting-only differences.
- `integrity.json`: aggregate counts and all 23 checks.
- `operations.json`: privileges, index/constraint validity and activity summary.
- `final-metadata.json`: timestamp, type namespace and event/default-ACL checks.
- `readiness-report.txt`: this report for download.
- `metadata-appendix.txt`: metadata and aggregate evidence for review.

**Stopped after read-only assessment. No database change is authorized by this
report or has been performed.**
