# Phase 2A: Drizzle compatibility and safe migration plan

## Status and approval boundary

Prepared in development, **without database connections or database changes**.
No migration, schema push, live QBO authorization, credential operation, worker,
schedule activation, publishing, or deployment was performed.

This prepares declarations and an offline comparison. It does **not** authorize
applying the schema or establish that a live environment matches the repository.
Stop here for review. Any database connection, clone rehearsal, or migration
requires separate approval identifying its environment and exact artifact.

The authoritative corrected proposal remains byte-for-byte unchanged:

`docs/sql/phase-2a-financial-statements.corrected.proposed.sql`

SHA-256:

`9aa325a67d3ca5d36ec3aab748be67b631571436e0fcc25d097e8165fe9f8ed0`

It retains its deliberate execution blocker and final `ROLLBACK`. It is not
registered in a migration journal or invoked by startup, build, or post-merge.
The original superseded proposal was not edited either.

## What is represented

| Object | Declaration / ownership |
|---|---|
| `financial_sync_schedules` | `lib/db/src/schema/financial-sync-schedules.ts` |
| `financial_sync_jobs` | `lib/db/src/schema/financial-sync-jobs.ts` |
| `financial_statement_snapshots` | `lib/db/src/schema/financial-statement-snapshots.ts` |
| `financial_statement_lines` | `lib/db/src/schema/financial-statement-lines.ts` |
| `financial_source_amount`, `financial_calculated_amount` | Custom Drizzle column types and explicit check-expression metadata in `financial-statement-types.ts`; actual PostgreSQL domain creation remains reviewed SQL |

All declarations are exported through the existing schema barrel. Importing a
declaration does not create a table, read financial data, or enable a service.
No existing application route, query, provider service, or table declaration was
changed. Pending objects must not be queried before their approved migration.

The comparison covers **4 tables, 97 columns, 60 CHECK constraints, 12 foreign
keys, 7 named unique constraints, 13 explicit indexes, and 2 domain expressions**.
Primary keys, defaults, generated expressions, nullability, index direction and
null ordering, partial predicates, FK column order, and referential actions are
checked against the hash-pinned SQL.

### Integrity details

- The six-column line FK is ordered:
  `(snapshot_id, organization_id, company_id, integration_id, statement_type,
  snapshot_expected_line_count)` → `(id, organization_id, company_id,
  integration_id, statement_type, expected_line_count)`.
- The seven-column schedule and eight-column job-to-snapshot relationships retain
  their exact order and scope; existing company/integration/run keys are unchanged.
- Ordinal uniqueness, parent count pin, checks, and FKs retain PostgreSQL's
  **NOT DEFERRABLE default**. Drizzle has no deferrability field here. The explicit
  SQL still states NOT DEFERRABLE for the corrected ordinal/FK protections.
- `difference` is unconstrained `numeric GENERATED ALWAYS AS
  (calculated_amount - reported_amount) STORED`. It is excluded from inferred
  insert fields. Its selected value is `string | null`, not a JS number.
- Source and calculated amounts are exact decimal strings. Domains use
  unconstrained numeric plus strict bounds and an eight-decimal-value check;
  **numeric(p,s) is not substituted**, because it rounds inputs first.
  Runtime mappers reject JS numbers, nonfinite values, exponent notation, excessive
  bounds and nonzero precision beyond eight places. Trailing zeroes are accepted.
  Plain-string syntax is intentionally narrower than PostgreSQL numeric input.
- `ingest_xid` is an unsigned 64-bit decimal **string**, range checked in both
  directions; lease generations use native `bigint`, not JS number. A future JSON
  API must serialize bigint values explicitly to strings.
- Calendar dates and timestamp values use string modes, avoiding calendar timezone
  shifts and preserving sub-millisecond timestamp precision.
- `source_payload_sha256` and `ingest_xid` have **no database DEFAULT** in either
  proposal or generated metadata. Drizzle's runtime-only `$defaultFn` emits SQL
  NULL for omitted values; the BEFORE INSERT trigger replaces those values before
  NOT NULL validation. The exported insert DTO omits both fields. Mock SQL
  generation verifies omission compiles without adding fake DDL defaults.
  This is not a substitute for installing the triggers.
- Schedules still default to disabled; no consumer, claimant, or scheduler was added.

## Explicit SQL is authoritative

The pinned proposal contains two domains, five functions, six user triggers,
four tables and thirteen indexes: **30 CREATE statements**.

Drizzle-kit 0.31.10 does not manage these domain definitions or the procedural
integrity contract. In particular it does not generate:

- `financial_job_identity_guard`
- `financial_snapshot_open`
- `financial_history_immutable`
- `financial_line_open`
- `financial_snapshot_seal`
- Their six associated triggers, including the deferred constraint seal trigger.

Append-only history, same-transaction line insertion, lease/source/membership
checks, database-derived hash/xid, sealing and reconciliation are still enforced
by that reviewed SQL, not by TypeScript types or a schema push.

The standard `push` and `push-force` commands now fail at config evaluation,
**before credential lookup**, with an explicit reviewed-migration instruction.
Guard tests evaluate the config with an empty synthetic environment; they do not
invoke a push command. This is a workflow guard, not a security boundary against
someone deliberately supplying another config or calling programmatic push.

The pre-existing automatic push command was removed from `scripts/post-merge.sh`.
Dependency installation remains; post-merge database changes are intentionally
skipped. The script was syntax checked, not executed. No dependency was added.

## Generated diff review

Reproduce with:

```sh
pnpm --filter @workspace/db test:financial-schema
```

Outputs, ignored by Git and deployment:

- `generated-artifacts/phase-2a-drizzle/schema-diff.review-only.sql`
- `generated-artifacts/phase-2a-drizzle/summary.json`

The **29-statement Drizzle comparison** consists of:

- 4 CREATE TABLE statements;
- 12 ALTER TABLE ADD FOREIGN KEY statements, targeting only the new tables;
- 13 CREATE INDEX / CREATE UNIQUE INDEX statements.

**No destructive or unexpected existing-object changes were found.**
No DROP, TRUNCATE, data mutation, old-table ALTER, or existing enum change appears.
All 18 baseline table metadata objects and every existing enum match exactly.
This includes QBO connection declarations, account mappings, legacy
`financial_report_snapshots`, and all other application tables.
The original schema files for those tables were not edited.

**Do not execute the generated comparison.** It is deliberately labeled review-only:
it omits the two domains, five functions and six triggers. It is not the complete
migration. The complete corrected SQL is the only reviewed integrity definition.

Two serializer details were corrected in declarations while preparing the diff:

1. `bigint` default is expressed as SQL `0`, rather than a JS `0n` literal which
   drizzle-kit cannot JSON-serialize. Runtime lease generation remains bigint.
2. Descending history index columns explicitly use NULLS FIRST, matching the SQL
   proposal's PostgreSQL DESC default, rather than Drizzle's NULLS LAST default.

Custom domain names are deliberately unqualified in Drizzle's `dataType()`:
drizzle-kit otherwise quotes `public.financial_source_amount` as a single
identifier, which is not the schema-qualified domain. Generated comparisons use
`"financial_source_amount"` and `"financial_calculated_amount"`; the authoritative
SQL explicitly uses `public.financial_*`. Future operations must use a trusted
search path and explicitly qualified domain names in migration SQL. Drizzle does
not serialize domain ownership/checks as first-class schema objects.

The declaration-to-declaration round trip produces an empty diff. This is an
**offline serializer check**, not PostgreSQL introspection or a live no-op upgrade
test. No live catalog, row fingerprint, OID, or token contents were read here.

## Verification results

| Check | Result |
|---|---|
| Full workspace `pnpm run typecheck` | PASS |
| Compile-only financial insert/read contracts | PASS |
| Hash-pinned SQL-to-Drizzle structural comparison | PASS |
| Offline declaration round trip | PASS: no-op |
| Push/force-push config guard and no post-merge push | PASS |
| Exact decimals, xid8, bigint and mock snapshot insertion | PASS |
| Existing reporting migration regression | PASS: additive |
| Existing legacy financial snapshot migration regression | PASS: five additive statements |
| Existing QBO report-shape / P&L reconciliation / rendered empty state tests | PASS: 6 tests |
| Existing workspace navigation / company preservation tests | PASS: 3 tests |
| Existing authorized reporting-company selection tests | PASS: 3 tests |
| Shell/JavaScript syntax and whitespace checks | PASS |

Commands:

```sh
pnpm run typecheck
pnpm --filter @workspace/db test:financial-types
pnpm --filter @workspace/db test:financial-schema
pnpm --filter @workspace/db test:financial-offline
node lib/db/reporting-migration.test.cjs
node lib/db/financial-migration.test.cjs
git diff --check
bash -n scripts/post-merge.sh
node --check lib/db/development/corrected-clone-rehearsal.cjs
```

The new offline regression runner rebuilds three existing suites without changing
their source. It rejects database/Clerk imports, receives no database/provider
configuration, and forbids fetch. Next's `server-only` compile-time marker is
stubbed only for these pure parser/render tests; JSX uses the automatic transform.
Initial harness runs exposed those two standalone bundling requirements and were
corrected; the final run passes all 12 tests. No production code was changed to
accommodate the harness.

Database-dependent authorization, accounting, persistence and token-store tests
were **not run**: they create database fixtures and would violate this approval
boundary. Neither actual QBO authorization nor provider requests were tested.
The earlier physical clone rehearsal remains historical evidence only:
`docs/phase-2a-corrected-rehearsal-results.md`.

The prior clone runner was adjusted to exclude the four pending declarations
when reconstructing its original 18-table baseline. It was **not executed**.

## Safe future migration sequence — requires separate approval

1. Approve the exact environment and read-only preflight scope. Verify PostgreSQL
   version, schema, prerequisite enum/unique/FK keys, migration history, privileges,
   object-name conflicts, backups and recovery. Do not infer any of this from
   offline metadata; do not automatically repair unexpected drift.
2. Agree on the remaining worker policies below. If changing the proposal, make
   a separately reviewed revision, compute its new hash, and repeat approved
   isolation/reconciliation/sealing/fencing acceptance tests. Do not silently edit
   this hash-pinned proposal.
3. With separate clone-only approval, rehearse the exact execution candidate
   alongside these declarations on a disposable PostgreSQL clone. Inspect actual
   ordered FK columns/actions and NOT DEFERRABLE flags; generated/default
   expressions; domains/bounds; all function bodies and trigger enablement;
   deferred sealing; early flush; zero-line cases; and immutable history.
   Compare existing data/key/OID fingerprints. Verify cleanup.
4. Prepare a separate explicit execution migration from the approved proposal.
   Preserve the review proposal unchanged. Remove its intentional blocker and
   replace its ending ROLLBACK with COMMIT **only in that approved candidate**.
   Review candidate hash, full content, transaction/timeout policy and provenance.
   Install domains → schedules → jobs → snapshots → lines, with dependent keys
   available, then all functions/triggers as specified, in one transaction.
   Never also apply the incomplete Drizzle comparison or the superseded proposal.
5. Approve applying that exact candidate to the named development database.
   Apply once using an explicit SQL migration process with error-stop semantics,
   checked transaction outcome and a recorded migration entry/checksum.
   There is deliberately no automatic runner/journal registration in this change.
6. Verify the physical contract and negative cases before allowing any writer.
   Record the actual applied schema as the reviewed Drizzle baseline; validate
   future diffs without push. Treat introspection/domain/trigger omissions as
   compatibility gaps, not permission to replace objects to satisfy a serializer.
7. Keep all financial workers/schedules disabled. Future workers, provider parsing,
   APIs, accounting acceptance and activation require their own review. Production
   preflight, migration and any deployment require separate approval.

Failure before commit must roll back the whole migration. After real history
exists, rollback must not DROP the history tables: disable writers and prepare a
reviewed forward repair/recovery plan. No automatic destructive down migration.

## Remaining risks / compatibility gaps

- **Live preservation unverified:** no database was connected. Existing declarations
  are unchanged; actual catalog/data preservation is a later approval-gated check.
- **Drizzle is not a complete migration source:** native domain objects, functions,
  trigger bodies/enablement, deferrability metadata and privileges need explicit
  SQL ownership plus physical catalog acceptance. No database round trip was run.
- **Publication deadline:** earlier rehearsal permits a publisher that locked and
  opened under a valid lease to commit after wall-clock expiry. Row locks block
  takeover; this does not enforce a strict final-COMMIT deadline.
- **Claim generation:** existing SQL rejects decreasing generations but does not
  force incrementing generation/attempt on every token change. A full atomic
  claim/reclaim state machine and completed-statement-bundle gate are still
  required before activating workers. This change does not revise that policy.
- **Financial accuracy:** matching declarations do not prove a future parser
  faithfully normalizes native QBO rows, currencies, accounting basis, report
  controls, system equity, fiscal periods or historical revisions. No FX,
  consolidation, mapping freeze or analytics engine is introduced.
- **Tenant isolation:** ordered FKs preserve scope; future endpoint and worker
  membership/OWNER/ADMIN checks and source resolution remain necessary. No RLS,
  Clerk Organizations or security architecture change was introduced.
- **Privileged immutability bypass:** ordinary UPDATE/DELETE prevention is
  SQL-trigger based. Owner/superuser operations, disabled triggers and TRUNCATE
  are outside that guarantee; separate role/privilege hardening is still needed.
- **Pending declarations:** schema exports describe approved architecture, not
  installed objects. No application code should write these tables until the
  complete SQL contract is applied and independently verified.

## Files prepared

- Five new financial schema/type modules and schema barrel exports.
- `lib/db/drizzle.config.ts`: fail-closed push guard.
- `lib/db/package.json`: three offline verification commands.
- `lib/db/tsconfig.financial-tests.json` and three development test/runner files.
- `lib/db/development/corrected-clone-rehearsal.cjs`: preserve legacy-only baseline.
- `scripts/post-merge.sh`: no automatic schema push.
- This runbook; generated review-only diff, summary and regression logs are in the
  ignored `generated-artifacts/phase-2a-drizzle/` directory.

**Stopped for review. No database changes are authorized by this preparation.**
