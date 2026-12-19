# Final financial migration preparation — development only

## Review summary

**Preparation and isolated verification complete. Shared development has NOT
been migrated. No backup or restore of the shared database was performed.**

Version: `financial-phase2a-worker-safety-001`

Exact executable candidate:

`lib/db/migrations/prepared/financial-phase2a-worker-safety-001/migration.sql`

Candidate SHA-256:

```text
1a070cb0f7b16724fc44deb43574aafcbf754b0a40ce7c9344fcce2647430152
```

This file is executable SQL, not a proposal with a deliberate blocker. Its
existence and successful rehearsal are **not permission to run it on a shared
database**. It has no startup, post-merge, deployment, scheduler or Drizzle
migration-journal registration. No shared-database executor was added.

### Originals preserved

```text
docs/sql/phase-2a-financial-statements.corrected.proposed.sql
9aa325a67d3ca5d36ec3aab748be67b631571436e0fcc25d097e8165fe9f8ed0
```

```text
docs/sql/financial-worker-safety.proposed.sql
058f36d525b3a8967d44b6b2856f894911430b5a21bdba34bb83834e32d5f1ad
```

The original proposals, including their blockers and final ROLLBACKs, are
unchanged. The preparation verifier checks both hashes before accepting or
rehearsing the candidate.

## Exact combination and non-destructive scope

The candidate has **38 top-level statements**:

1. One `BEGIN`.
2. One `SET LOCAL lock_timeout = '5s'`.
3. One `SET LOCAL statement_timeout = '30s'`.
4. All 30 base CREATE statements, in their reviewed dependency order:
   domains → schedules → jobs → snapshots → lines → dependent indexes/functions/
   triggers as ordered in the reviewed base.
5. All four worker CREATE statements, in their reviewed order.
6. One `COMMIT`.

Only top-level review blockers, duplicated transaction/timeout wrappers and final
proposal ROLLBACKs were removed/reconciled. The approved CREATE statements and
function bodies are unchanged by the SQL-aware splitting/combination.

The candidate introduces exactly:

- 2 numeric domains;
- 4 new financial tables;
- 13 explicit indexes plus the approved implicit PK/unique indexes;
- 7 functions;
- 6 ordinary and 2 deferred constraint triggers.

There is **no top-level ALTER, DROP, TRUNCATE, INSERT, UPDATE, DELETE, GRANT or
REVOKE**, no new audit-table DDL, no backfill and no data conversion.
Existing tables/keys are not replaced. New foreign keys still acquire locks on
referenced existing tables; non-destructive does not mean zero blocking risk.
The 30-second statement timeout is **per statement, not a total migration
deadline**. Future execution must have its own bounded operational window.

Schedules default disabled; the migration inserts no jobs or schedules. Worker
routing, live QBO fetching and legacy report retrieval remain unchanged.

## Offline and actual isolated PostgreSQL verification

### Outcome

**32 distinct PostgreSQL verification groups PASS; 5 preparation unit tests PASS.
Zero unresolved failures.**

The exact combined candidate—not separate per-proposal installation copies—was
installed in private PostgreSQL 16.10 with TCP disabled and a private Unix socket.
The baseline was the repository's 18 legacy tables with synthetic fixtures.
No shared database connection, live QBO call, production access or credential
operation occurred.

The 32 groups consist of:

- All **29 worker-safety behavior groups** from the prior rehearsal, now exercised
  against the combined candidate: actual concurrent claims, reclaim generation/
  UUID advancement, stale/expired rejection, retries/exhaustion, company/firm/
  requester authorization, membership/source locks, complete P&L/Balance Sheet
  publication, premature success rejection, reconciliation, savepoints,
  append-only history and actual backend termination.
- **37 injected interruption points**: at every pre-COMMIT statement prefix,
  cause a real PostgreSQL error, roll back, then verify no new financial objects
  remain and all 18 legacy tables' rows, column definitions, constraint/index
  definitions and OIDs are unchanged.
- Actual client disconnect after all CREATEs but before COMMIT: PostgreSQL rolls
  back; no installed job table remains; baseline state is unchanged.
- Successful exact-candidate COMMIT with all baseline state unchanged.

The latter three groups required a harness-only correction: the first catalog
snapshot used `search_path=pg_catalog`, while the comparison initially used the
session default, causing qualified/unqualified display strings to differ.
All three were rerun successfully with identical serialization context.
The original 29 behavior groups remained passing and were not rerun without
reason. Candidate bytes and product behavior were not changed.

The durable audit preserves the initial verification-failed record as well as
the later successful focused result; failed evidence was not erased.

### Committed isolated candidate

Focused installation began: `2026-10-31T01:42:43.698Z`

COMMIT acknowledged: `2026-10-31T01:42:43.835Z`

The two private verification instances were stopped and removed. Temporary
PostgreSQL data directories were not retained; evidence is in the ignored
generated-artifact directory.

### Unit verification

Five offline tests verify:

1. Candidate bytes, manifest, source hashes and checksum sidecar agree.
2. Exactly one transaction/timeout pair and correct base→worker order.
3. Altered candidate bytes, including destructive additions, are rejected even
   if someone recomputes its checksum.
4. Wrong manifest version/checksum/source pins fail closed.
5. Shared-development audit truthfully says NOT_EXECUTED with null execution
   timestamps, and automatic registration remains false.

Commands already run:

```sh
node lib/db/development/financial-migration-candidate.cjs
node --test lib/db/development/financial-migration-candidate.test.cjs
node lib/db/development/worker-safety-clone-rehearsal.cjs --approved-isolated-clone --prepared-candidate
node lib/db/development/worker-safety-clone-rehearsal.cjs --approved-isolated-clone --prepared-candidate --candidate-only
```

These commands prepare/inspect files or run private PostgreSQL only. They are not
shared-database migration commands. No schema push was used.

### Coverage limitations

This is synthetic-data verification, not an exact shared-data backup/restore or
production clone. The earlier read-only development assessment found no populated
connections, mappings or financial history to validate. No actual network-level
lost-COMMIT-acknowledgement fault was injected for the migration. Disconnect before
COMMIT and every pre-COMMIT SQL failure were tested; ambiguous COMMIT recovery is
specified below rather than claimed as a completed wire-failure test.

The rehearsal role was the disposable cluster owner. Restricted-role operation,
real Clerk sessions, native QBO authenticity, production-scale locking and a
protected live-data restore remain outside the evidence.

## Durable migration audit — external, no additional database DDL

Directory:

`lib/db/migrations/prepared/financial-phase2a-worker-safety-001/`

- `manifest.json`: immutable version, candidate checksum, source hashes and scope.
- `SHA256SUMS`: independently checkable checksum sidecar.
- `audit/shared-development.not-executed.json`: preparation record; execution
  timestamp and completion timestamp are null; outcome NOT_EXECUTED.
- `audit/isolated-*.json`: exclusive-create per-event records for isolated runs,
  containing version, checksum, target, execution timestamp, completion timestamp,
  outcome, COMMIT acknowledgement, verification counts and cleanup.

The final focused run has a STARTED record and a terminal VERIFIED_ISOLATED record
linked through `started_audit`. An earlier VERIFICATION_FAILED record retains its
acknowledged local COMMIT and the three harness comparison failures. This
distinguishes installation outcome from subsequent verification outcome.

**Why external:** the approved candidate must be exactly the reviewed base plus
worker DDL. Adding an unreviewed database audit table would violate that boundary.
This does not pretend an external file is transactionally committed with database
DDL or cryptographically tamper-proof.

Before future shared execution, the approved operator must:

1. Preserve the version-controlled manifest and checksum, and store audit evidence
   in a durable restricted change record separate from transient runner output.
2. Create an exclusive new attempt/STARTED event with exact target, approval
   reference, candidate version/checksum and actual UTC execution start time
   **before** submitting migration SQL.
3. Never overwrite prior events or convert the historical NOT_EXECUTED event
   into a fabricated execution record.
4. Append a terminal event: APPLIED_VERIFIED, ROLLED_BACK_CONFIRMED,
   FAILED_BEFORE_EXECUTION, or COMMIT_OUTCOME_UNKNOWN, with actual timestamps,
   outcome evidence and a link to its STARTED event.
5. After ambiguous COMMIT, append a separate reconciliation event based on
   read-only catalog inspection. Keep the original uncertainty in the record.

No shared executor or automatic audit uploader was implemented. Those future
operator steps require approval. Any database-backed journal, permission change
or runner integration must be a separately reviewed change.

## Protected backup and restore verification plan — NOT performed

### Before taking any backup

- Obtain explicit approval for the source **development** database, backup method,
  protected destination, operator, access policy, retention and recovery targets
  (RPO/RTO). Do not assume migration-preparation approval covers data export.
- Confirm the source is the same approved development target. Never infer a
  production target from a development URL or run against an alternate endpoint.
- Choose an authorized consistent PostgreSQL snapshot or complete logical backup
  method, compatible with the installed PostgreSQL version. Include schema,
  constraints, indexes, functions, triggers and all application data.
- Agree on a quiet/write-coordinated window if needed. A consistent snapshot
  captures one point in time; writes after that point require reconciliation.

### Protection requirements

- Encrypt the backup at rest and in transit using approved managed tooling.
  Restrict access to named authorized operators; record retention/deletion rules.
- Keep backup bytes, decryption material and live row data outside Git, deployment
  bundles, downloadable public artifacts and application logs.
- Do not print connection strings, credentials, OAuth tokens or payloads.
- Preserve access to required secret configuration through the approved secrets
  process. A database backup containing encrypted QBO tokens is not usable without
  the corresponding encryption key. Do not read, rotate or copy keys as part of
  this preparation.
- Record an integrity checksum for the encrypted backup and the source snapshot
  time. Existence of a backup file alone is not restore verification.

### Separately authorized isolated restore verification

- Restore only into a disposable, network-isolated destination with no QBO
  egress, workers, schedules, app startup or production credentials.
- Use compatible tooling and validate object definitions, ordered keys,
  generated/domain/trigger behavior and row counts/fingerprints against the
  captured source state. Keep exact numeric comparisons in PostgreSQL; do not
  round-trip financial values through JavaScript numbers.
- Compare logical definitions across restored databases; catalog OIDs are not
  expected to survive a dump/restore. OID preservation is an in-place migration/
  rollback check, not a cross-cluster restore requirement.
- Record restore completion time, consistency results, access controls and
  cleanup. Securely remove test copies only under the approved retention policy.
- If populated history is available later, rehearse the exact migration on that
  protected restore and verify legacy fingerprints and financial continuity.

No backup command, data export, key operation or restore was run this turn.

## Interrupted / ambiguous migration detection and recovery

| Observation after an interruption | Safe response |
|---|---|
| Original execution backend still active/in transaction | Treat outcome as pending. Inspect activity/locks read-only under approval; do not rerun, terminate or cancel unrelated work |
| Backend ended; no candidate objects exist; baseline metadata remains intact | Record confirmed not-applied/rollback state after complete inspection; retry only under renewed approval and with audit evidence |
| All expected tables/domains/functions/triggers/keys exist with correct definitions | Treat catalog as installed; reconcile with audit/COMMIT evidence. Do not rerun CREATEs |
| Only some expected objects, wrong definitions, or legacy drift exists | Unexpected state: stop, keep workers disabled, preserve evidence; separately approve diagnosis/forward repair |
| COMMIT was submitted but reply was lost | Record COMMIT_OUTCOME_UNKNOWN, not assumed success or failure; wait for backend outcome and reconcile through read-only catalog checks |

The candidate is one transactional unit, so SQL failure/disconnect **before
COMMIT** rolls back all 34 CREATEs. The real prefix/disconnect tests confirm this.
Its CREATEs are deliberately non-idempotent; never add IF NOT EXISTS, DROP or
CASCADE to force a retry through a conflicting catalog.

Catalog compatibility proves current state, not exact historical provenance:
without an atomic database journal, a lost external audit update cannot be
reconstructed cryptographically from catalog objects alone. Preserve logs,
candidate checksum, operator records and explicit outcome evidence.

After acknowledged installation while tables remain unused, prefer leaving the
additive schema inactive while investigating any concern. Any uninstall requires
separate approval. Once real financial history exists, do not DROP history tables
or delete revisions. Use separately reviewed forward repair or restore into an
isolated target, reconcile post-backup changes, and never overwrite newer unrelated
application data just to undo this migration.

## Final execution checklist and approval boundaries

### Prepared now — no additional execution implied

- [x] Both reviewed originals unchanged and hash-verified.
- [x] Exact combined candidate, manifest, checksum sidecar and audit records.
- [x] No destructive existing-table/data statements or extra audit DDL.
- [x] Actual isolated PostgreSQL candidate installation/rollback/disconnect tests.
- [x] Worker-safety behavior and offline tamper/manifest tests.
- [x] Private environment cleanup; no active worker or schedule.
- [x] Backup/restore and interrupted-COMMIT plans documented.

### Requires separate explicit authorization before doing

- [ ] Renew shared-development read-only target/preflight inspection as needed.
- [ ] Take/export a protected shared-development backup and retain its data.
- [ ] Restore that backup to an isolated target and inspect real restored data.
- [ ] Change shared-database roles, grants, migration-journal schema or runner integration.
- [ ] Apply this exact candidate hash to the explicitly identified development
  database during the approved operational window.
- [ ] Perform any shared-database post-migration writes/negative tests; metadata
  verification can be separately authorized read-only.
- [ ] Cancel migration backends, perform a shared restore, uninstall objects or
  apply repair SQL after an interruption.
- [ ] Activate financial workers/schedules, perform live QBO calls/authorization,
  or change any credentials.
- [ ] Inspect/modify production, publish or deploy; all remain outside this approval.

Immediately before an authorized installation: refresh schema/data prerequisites,
name conflicts and locks; verify backup/restore evidence; confirm exact target,
execution role, candidate checksum and audit STARTED record; keep all writers
inactive; execute once with error-stop behavior; then inspect physical schema,
legacy fingerprints and explicit transaction outcome before recording success.

Remaining risks: no populated-history proof, no verified shared backup/restore,
no restricted-role rehearsal, external audit/COMMIT atomicity gap, possible FK
locking delays, privileged trigger bypass, sandbox-only QBO source support and
the existing final-validation—not strict wall-clock COMMIT—worker lease policy.

## Evidence and files

- Preparation/verifier: `lib/db/development/financial-migration-candidate.cjs`
- Unit tests: `lib/db/development/financial-migration-candidate.test.cjs`
- Extended private harness: `lib/db/development/worker-safety-clone-rehearsal.cjs`
- Durable candidate package: `lib/db/migrations/prepared/financial-phase2a-worker-safety-001/`
- Detailed prior readiness: `docs/financial-development-migration-readiness.md`
- Ignored run evidence: `generated-artifacts/financial-final-candidate-rehearsal/`

**Stopped after preparation and isolated verification. Awaiting explicit approval
before any shared database changes.**
