# Financial reporting migration — shared development result

## Outcome

**VERIFIED_SHARED_DEVELOPMENT — committed once, 14/14 verification checks passed.**

- Version: `financial-phase2a-worker-safety-001`
- Target: explicitly environment-scoped **shared development**, not production.
- Execution started: `2026-10-31T02:15:00.503Z`
- Verification completed: `2026-10-31T02:16:58.256Z`
- Migration execution attempts: **1**
- COMMIT acknowledgement: **received**, followed by a successful catalog receipt.
- Executor: **financial_migrator**, the approved restricted role.

Exact approved migration SHA-256:

```text
1a070cb0f7b16724fc44deb43574aafcbf754b0a40ce7c9344fcce2647430152
```

The original two SQL proposals and executable migration file are unchanged.
The prepared manifest/comments retain their historical preparation-only status;
the current shared execution status is recorded separately in the audit below.

## Preconditions

The user explicitly confirmed the encrypted package and checksum were saved
outside Replit and the original SESSION_SECRET independently preserved in secure
storage. This is **user-confirmed**, not an agent-performed external download or
password-vault inspection. No secret value was requested, displayed or written
into these records.

The development database's established fingerprint matched. All 18 legacy
tables' data fingerprints, columns, defaults, key definitions/OIDs and index
definitions/OIDs matched the verified backup baseline. Enum definitions also
matched. No Phase 2 objects were already installed.

The migration role was initially absent because the earlier role existed only
in the disposable rehearsal. That preflight stopped without attempting the
migration. The user separately approved restricted role creation and the
rehearsed grants; provisioning then committed in development.

## Restricted role

`financial_migrator` has LOGIN but no password was provisioned or exposed; the
environment-scoped database session selected it using SET LOCAL ROLE. It has:

- NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOINHERIT, NOREPLICATION, NOBYPASSRLS.
- No role memberships, ownership of legacy tables, database CREATE privilege,
  or legacy-table SELECT/INSERT/UPDATE/DELETE/TRUNCATE/TRIGGER grants.
- USAGE/CREATE on public schema; USAGE on PL/pgSQL and the two existing enum
  types needed by the migration.
- Column-scoped REFERENCES for users(id), companies(id, organization_id),
  integrations(id, company_id, provider), and sync_runs(id, company_id).

Existing PUBLIC privileges, application roles and legacy ownership were not
revoked or rewritten. The role owns the new financial objects, as rehearsed.
It is a migration role, not an independently hardened runtime-worker identity.

## Execution controls

The environment-scoped SQL interface executed a single envelope:

1. Open a fail-closed transaction with bounded lock/statement timeouts.
2. Acquire a transaction advisory lock, assert destination and unchanged legacy
   state, and reject already-installed/unexpected tables.
3. SET LOCAL ROLE financial_migrator and assert restricted role attributes.
4. Execute the approved migration file **byte-for-byte unchanged, once**.
5. Obtain a post-COMMIT catalog receipt showing four tables owned by that role.

The approved file's BEGIN is nested inside the protective transaction. PostgreSQL
does not create a second transaction for nested BEGIN; the file's COMMIT closes
the single actual transaction. This protects against accidentally continuing as
an administrative role if a preceding role/guard statement fails. It does not
add or revise financial DDL. The complete envelope has its own audit checksum.

No migration retry occurred.

## Installed and verified

| Objects | Count |
|---|---:|
| Financial tables | 4 |
| Exact-numeric domains | 2 |
| Financial table constraints | 85 |
| Explicit approved indexes | 13 |
| Total financial indexes, including PK/UNIQUE indexes | 24 |
| Trigger functions | 7 |
| Enabled user triggers | 8 |

Tables:

- `financial_sync_schedules`
- `financial_sync_jobs`
- `financial_statement_snapshots`
- `financial_statement_lines`

Verification covered:

- Every named approved constraint exists; all financial constraints are validated.
- Every explicit index exists; all financial indexes are valid and ready.
- All seven PostgreSQL function-body SHA-256 values exactly match the approved
  SQL bodies; functions remain invoker-security PL/pgSQL owned by the restricted
  role.
- All eight triggers have the correct table, enabled status and deferred/immediate
  properties, including the snapshot sealing and successful-bundle checks.
- The ordered six-column line→snapshot FK is correct and not deferrable.
- Line ordinal uniqueness is immediate.
- The stored generated numeric difference and snapshot xid8 identity are intact.
- All four new tables have **zero rows**, and **zero schedules are enabled**.

Worker protections were verified as installed definitions/body hashes and enabled
triggers. No workers were activated, financial jobs submitted, provider calls made,
or shared-database negative-case fixtures inserted. The earlier isolated behavior
tests remain separate evidence, not tests rerun against shared user data.

### Catalog verifier correction

An initial strict textual comparison rejected PostgreSQL's equivalent expression:

```text
((calculated_amount)::numeric - (reported_amount)::numeric)
```

PostgreSQL deparses domain operands with explicit casts to their underlying
numeric type. The comparison was corrected to normalize those base-type casts.
Verification then passed using the already captured catalog. No SQL or database
object was changed, and the migration was not repeated. The initial failed-check
audit remains historical; the terminal verified event records its resolution.

## Existing records preserved

- **3 companies**: same original row fingerprints.
- **1 organization**: same original row fingerprint.
- Users and firm memberships: original fingerprints preserved.
- **All 18 legacy tables**: unchanged data fingerprints and column/key/index
  definitions and identities.
- Existing integrations, QBO connection tables, account mappings, legacy
  financial_report_snapshots and reporting tables retain their original schemas
  and data state. These source tables were empty where previously documented;
  this is not a claim that populated financial history was exercised.

New foreign keys naturally add PostgreSQL-managed dependency/internal RI trigger
relationships. No original legacy columns, keys, indexes or application rows were
altered or replaced.

## Durable audit

Current status manifest:

```text
lib/db/migrations/prepared/financial-phase2a-worker-safety-001/audit/shared-development.current.json
```

Terminal event:

```text
shared-development-2bf1d6ca-d5a4-4444-bb05-f717f5a94787-verified.json
```

The audit retains the version, migration checksum, execution-envelope checksum,
role, timestamps, approval scope, STARTED record, acknowledged commit receipt,
single execution attempt and verification results. Historical NOT_EXECUTED,
blocked preflight and textual-verifier records are retained, not rewritten.

Evidence in `generated-artifacts/shared-financial-migration/`:

- `preflight.json`
- `role-verification.json`
- `execution-envelope.sql`
- `execution-result.json`
- `post-migration-catalog.json`
- `verification-results.json`

External audit events are not a database-atomic migration journal. Here a COMMIT
acknowledgement and independent post-commit catalog checks both succeeded. Future
operators must not replay this migration; inspect the current audit/catalog.
An ambiguous future commit must stop automatic retries.

## Boundaries

No production connection, Drizzle schema push, live QBO synchronization,
credential rotation, worker/schedule activation, application code change or
deployment occurred. The original encrypted workspace backup remains preserved,
and the independent recovery copy/secret retention is user-confirmed.

Development now intentionally differs from production. This successful
development installation is not proof or approval of any future Publish schema
diff; procedural/domain protections still require deliberate review.

**Stopped after successful shared-development verification.**
