# Corrected Phase 2A — isolated PostgreSQL rehearsal

## Outcome

**33 distinct validation checks PASS; no outstanding validation failures.**
Two additional diagnostic probes reproduced known worker-policy limitations;
these are not claims that stricter lease policies passed.

**No application migration is authorized or applied.** Further application
schema changes, worker implementation/activation and publishing require separate
approval. The tested ordinal correction blocks the original early-flush defect.

Approved proposal:
`docs/sql/phase-2a-financial-statements.corrected.proposed.sql`

Verified unchanged SHA-256 before execution and after rehearsal:
`9aa325a67d3ca5d36ec3aab748be67b631571436e0fcc25d097e8165fe9f8ed0`

## Isolation and important limitation

- Used PostgreSQL **16.10**, installed locally; no package installation.
- Started three physically separate disposable clusters for the main pass,
  focused catalog follow-up and additional targeted edge checks.
- Each cluster used a fresh data directory, a private Unix socket inside a
  mode-0700 directory, and **empty listen_addresses** (TCP disabled).
- Verified each server's actual `data_directory` and `listen_addresses`.
- Passed only explicit private-socket connection settings to test clients.
  Child processes received no DATABASE_URL or PG* environment settings.
- **No connection to shared development or production was made**, even read-only.
  No application/provider/authentication modules were imported.
- To respect that boundary, reconstructed **18 baseline tables offline from
  current repository Drizzle declarations** and populated synthetic firms,
  Companies, memberships, QBO realms and legacy exact-decimal report evidence.
- This is **not a live catalog/data clone**. It cannot prove that the current
  shared or production catalogs/data match those declarations. An approved
  future target-catalog comparison and real-data compatibility review remain
  separate gates.
- The legacy-preservation assertions refer to this isolated synthetic baseline,
  not a fingerprint of live application data.
- All three PostgreSQL instances were stopped, their private data/socket
  directories removed, and removal verified. No cluster directories remain.

No QBO authorization, provider calls, real Clerk identities, active schedules,
publishing, credentials changes or shared application writes occurred.

## Separate execution artifacts

The approved proposal was never edited. A separate standalone harness verifies
the exact hash, builds a temporary derived runner, and emits
`execution.clone-only.sql`. The runner extracts only the approved 30 CREATE
statements, substitutes its disposable namespace, and commits that scratch
schema solely inside the private PostgreSQL instance for cross-transaction tests.

It excludes the proposal-only DO blocker from installation, but tests the
blocker separately in a savepoint. It replaces the proposal's final ROLLBACK
with explicitly controlled clone-only transactions. Failed cases roll back.

Harness source:

- `lib/db/development/corrected-clone-rehearsal.cjs`
- `lib/db/development/corrected-clone-tests.cjs`

The original rehearsal runner and original/corrected proposal files are
unchanged. These scripts are not registered with startup, builds, migrations,
workflows or a scheduler.

## PASS/FAIL matrix

| Check | Result / evidence |
|---|---|
| Exact approved file hash | PASS — checked before execution and afterwards |
| PostgreSQL DDL | PASS — all 30 CREATE statements compile/install |
| Tables, domains, FKs, indexes | PASS — four new tables; constraints validated; indexes valid/ready; no cross-namespace FK/type dependencies |
| Interrupted migration | PASS — all 31 prefix boundaries roll back; existing synthetic rows, columns, key/index definitions and OIDs unchanged after every statement |
| Source amount precision | PASS — exact 8-decimal large values retained; excess precision, bound overflow, NaN and infinities rejected |
| Calculated amount precision | PASS — excess scale, overflow, NaN and infinities rejected; large-value net-income subtraction retains the last decimal |
| P&L | PASS — monthly, prior-month, prior-year and fiscal-YTD; positive native net-income controls |
| P&L negative arithmetic | PASS — native/control mismatch and account-derived net-income mismatch rejected independently |
| Balance Sheet | PASS — month-end accounts, native system equity and native totals reconcile |
| Balance Sheet negative arithmetic | PASS — unbalanced Assets versus Liabilities + Equity rejected |
| Company/source dimensions | PASS — separate Companies/realms, Cash/Accrual, currencies and historical revisions coexist |
| Period and source metadata | PASS — invalid periods and missing supported currency/time rejected; unsupported evidence can retain unknown headers |
| No-activity | PASS — zero-line NO_ACTIVITY allowed; nonzero monetary evidence rejected; reconciled zero-line P&L still requires a native control |
| Completeness | PASS — missing lines fail early sealing and deferred COMMIT |
| Early-flush regression | PASS — flush valid snapshot, restore deferred mode, attempt extra row: insert rejected and only declared rows commit |
| All quality statuses | PASS — late-line protection also exercised for NO_ACTIVITY, UNRECONCILED and UNSUPPORTED |
| Ordinal constraints | PASS — duplicates, negatives, upper-bound overflow and NULL rejected |
| Parent count pin | PASS — forged, zero, oversized and NULL pins rejected |
| Boundary cardinalities | PASS — N=0, N=1, highest legal ordinal and maximum count |
| Savepoints | PASS — rolling back a line also rolls back its seal; missing line fails again; completed immutable evidence cannot be modified |
| Multi-row operations | PASS — INSERT SELECT is atomic on invalid ordinal; ON CONFLICT DO NOTHING cannot hide missing rows or exceed bounds |
| Maximum line set | PASS — 100,100 synthetic UNRECONCILED lines inserted/sealed in 11,886 ms on this run; not a production benchmark |
| Tenant FKs | PASS — wrong firm, Integration, parent statement type and count rejected |
| Role authority | PASS — OWNER and ADMIN publication accepted; MEMBER and revoked authority rejected |
| Native uniqueness | PASS — account, control and line-key duplicates separately rejected with spare valid ordinal slots, so ordinal uniqueness cannot mask these checks |
| Job/schedule rules | PASS — idempotency, provider, schedule-author and cycle scope; schedule defaults disabled |
| Stale/expired lease | PASS — wrong token/attempt/generation rejected; expiry while waiting for the job lock rejected; current takeover fence accepted |
| Source change | PASS — changed realm/source identity rejected |
| Publication concurrency | PASS — competing membership, connection and lease mutations hit lock timeout; advisory lock and SKIP LOCKED behavior confirmed |
| Immutable history | PASS — UPDATE/DELETE rejected; later transaction cannot append; hash/ingest identity database-assigned |
| Failed publication | PASS — deferred COMMIT failure removes new job, snapshot, lines and apparent job completion atomically |
| Future Drizzle metadata contract | PASS — ordered six-column parent FK, immediate ordinal key, domains, generated difference, xid8 and all six user triggers inspected |
| Cleanup | PASS — scratch schemas and all three physical clusters removed |

The table groups related assertions; the consolidated machine report records
33 distinct validation check groups plus two residual-policy probes.

### Harness-only failure and focused verification

The initial run recorded **30 passed / 1 failed**. Its sole failure was a
JavaScript catalog assertion: PostgreSQL `name[]` arrived as a string rather
than a decoded array. No DDL or financial constraint failed.

Changed only that catalog query to select `attname::text`, then performed a
focused follow-up in another private instance: **4 passed / 0 failed**, including
the corrected catalog assertion and unchanged-baseline checks.

A further focused pass isolated native uniqueness indexes, negative P&L/Balance
Sheet arithmetic, ADMIN/MEMBER publication and calculated-domain precision:
**7 passed / 0 failed**. Repeated setup checks are not double-counted in the
33 distinct validations. All initial logs and the historical assertion remain
available; the first run's nonzero exit was not suppressed.

## All PostgreSQL errors

There were **84 client-visible PostgreSQL errors**, all expected negative-test
rejections. No unexpected PostgreSQL error remains.

| SQLSTATE | Count | Meaning exercised |
|---|---:|---|
| 23502 | 2 | NULL ordinal/count pin |
| 23503 | 9 | Foreign-key scope, schedule authorizer and parent count |
| 23505 | 10 | Request/cycle/ordinal/account/control/line-key uniqueness |
| 23514 | 28 | Domain, period, metadata, provider, schedule and ordinal checks |
| P0001 | 32 | Deliberate review guard; completeness/reconciliation, role, source, lease, identity and immutability trigger exceptions |
| 55P03 | 3 | Expected competing-session lock timeouts |

The interruption loop additionally raises and catches **31 deliberate ZX001
exceptions inside PostgreSQL subtransactions**. They are handled by the loop,
not returned as client errors.

Every client-visible error, with test name, exact message, SQLSTATE, constraint,
detail, context/hint and routine when supplied by PostgreSQL, is retained in:

- `generated-artifacts/phase-2a-corrected-rehearsal/all-postgresql-errors.json`
- `generated-artifacts/phase-2a-corrected-rehearsal/all-postgresql-errors.csv`
- `generated-artifacts/phase-2a-corrected-rehearsal/full-results.txt`

Per-run PostgreSQL server logs, stdout/stderr, temporary scripts, execution SQL,
baseline SQL and summaries are retained under that same directory and its
`catalog-followup/` and `edge-followup/` subdirectories. Generated outputs are
excluded from Git/deployment using `.gitignore` and `.replitignore`.

## Confirmed worker-policy limitations and recommended corrections

### 1. Opening lease validity is not a final COMMIT deadline

**REPRODUCED:** a snapshot opens with a valid lease under its job-row lock;
the lease is then expired in the transaction; sealing and completion can commit.

The row lock prevents a competing worker from reclaiming that job concurrently.
This is therefore not evidence that a reclaimed worker bypassed the current
fence; it demonstrates that the schema does not enforce a wall-clock deadline
at final COMMIT.

**Recommendation:** explicitly choose the required policy before worker
activation. If a locked, already-open publication may finish, document that rule
and tightly bound publication duration. If stricter deadline semantics are
required, separately review the transaction/worker design. A deferred-trigger
check alone must not be represented as an unconditional final-commit hook.

### 2. Generation is nondecreasing, not required to advance on replacement

**REPRODUCED:** changing a job's lease ID without incrementing generation is
accepted. The old lease ID still fails the current tuple comparison, but the
database does not enforce the stronger generation-per-claim contract.

**Recommendation:** make claims/reclaims atomically allocate a fresh lease ID
and advance generation/attempt according to a defined state machine. Consider a
reviewed database claim function or stronger transition guards if the database
must enforce that policy. The current guard also does not prove a SUCCEEDED job
has the full expected statement bundle; completion remains a worker obligation.

No proposed SQL correction for either policy was made during this rehearsal.

## Drizzle compatibility gate

The physical metadata check confirms:

- Parent/child FK order is exactly
  `(snapshot_id, organization_id, company_id, integration_id, statement_type,
  snapshot_expected_line_count)` →
  `(id, organization_id, company_id, integration_id, statement_type,
  expected_line_count)`.
- Parent FK and ordinal uniqueness are nondeferrable.
- Required ordinal/count columns are int4 NOT NULL without defaults.
- Reported/calculated amounts use the two numeric domains, not rounding
  `numeric(24,8)` columns.
- `difference` is a stored generated numeric expression.
- `ingest_xid` is xid8; opening triggers populate ingestion identity/payload hash.
- Six application triggers are present.

**Still required before application migration:** matching exported Drizzle
declarations/custom types, explicit function/trigger lifecycle handling, and
review of the generated diff/no-op round-trip in an isolated instance. Existing
Drizzle exports omit the new objects; a schema push against unchanged models
could propose deleting or replacing them. This rehearsal did not implement
future declarations or run any push.

## Remaining accounting and security boundaries

- Synthetic arithmetic fixtures do not authenticate QBO responses or prove a
  real parser faithfully normalizes all native accounts, signs and subtotals.
  No interactive two-company OAuth or live QBO reconciliation was performed.
- Exact SQL amounts do not protect against future JavaScript floating-point
  conversion or a false source-to-line mapping.
- Without RLS, reads and job requests remain dependent on server-derived
  Clerk identity, firm membership and Company filters. Named-requester membership
  checks are not authentication of an arbitrary SQL caller.
- Owner/superuser trigger bypass and TRUNCATE remain outside the immutable-DML
  guarantee. Restricted runtime-role and retention controls require separate
  review, already tracked independently.
- Frozen management mappings, FX and consolidation are not implemented.
- Real target-catalog/history compatibility is unverified because connecting
  to shared development/production was explicitly forbidden.

## Reproduction

```sh
node lib/db/development/corrected-clone-rehearsal.cjs --approved-isolated-clone
node lib/db/development/corrected-clone-rehearsal.cjs --approved-isolated-clone --catalog-only
node lib/db/development/corrected-clone-rehearsal.cjs --approved-isolated-clone --edge-only
node lib/db/development/corrected-clone-rehearsal.cjs --summarize
```

The first command exercises all tests in the current harness; focused commands
exist to verify fixes/new edge checks without repeating passing work.
Reproduction itself requires approval for a new rehearsal. No further execution
or implementation was started after these results.
