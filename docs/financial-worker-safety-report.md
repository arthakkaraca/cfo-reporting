# Financial synchronization worker safety — implementation review

## Status and execution boundary

Development-only implementation prepared. **No database connections or execution
occurred.** No shared-development or production data, QBO requests, credentials,
scheduled jobs, publishing, or deployments were touched.

The new worker command factory is **inactive**: no application service imports
it, no route invokes it, and no polling process or scheduler was added. Existing
financial reporting and authentication paths remain unchanged. New tables remain
proposed, not assumed installed.

This change is ready for code/SQL review, **not worker activation**. Separate
approval is needed before any database execution or deployment.

## Implemented files

Under `artifacts/cfo-reporting/lib/financial/worker/`:

- `policy.ts`: lease, attempt, retry and failure-state policy.
- `bundle.ts`: complete-period requirements, exact-decimal reconciliation and
  source-header/scope validation.
- `service.ts`: claim, publish, failure, explicit reconnect resume, and
  reauthorized outcome inspection.
- `postgres-store.ts`: parameterized transactional PostgreSQL adapter.
- `server.ts`: verified Clerk session boundary; no automatic pool creation.
- `worker.test.ts`: offline policy-model and driver-contract tests.

Other files:

- `lib/db/src/index.ts`: type-only exports of the existing pg pool/client types.
  No connection initialization or existing query behavior changed.
- `lib/db/package.json`: `test:worker-safety` command.
- `lib/db/development/worker-safety-offline.cjs`: credential-free offline runner,
  static proposal checks and test evidence output.
- `docs/sql/financial-worker-safety.proposed.sql`: blocked SQL proposal.
- This implementation report.

No dependencies were added. Existing Drizzle schema declarations and the
corrected base proposal are unchanged.

## Claiming, fencing and state transitions

Each operation:

1. Obtains Clerk `auth().userId` through the server-only boundary, never from
   request data. There is no public worker endpoint in this change.
2. Locks the targeted job using `FOR UPDATE SKIP LOCKED`, scoped to that Clerk
   user's actual PostgreSQL user, original requester, organization and current
   OWNER/ADMIN membership. Missing, foreign, revoked and busy jobs do not disclose
   job contents.
3. Rechecks and locks user, membership, company, integration and QBO source
   identity rows. No provisioning or first-owner bootstrap occurs.
4. Uses fail-fast transaction advisory locks for the current realm (the existing
   provider-lock namespace) and company. The source check hashes the current
   realm internally; no credentials are selected.
5. Uses the database clock and compare-and-set predicates for every claim or
   completion. Application time alone never authorizes a final state change.

Only the original requester, while still OWNER/ADMIN, can execute that job.
Another administrator cannot silently inherit it. A revoked request must be
replaced by a newly authorized request. Current permissions are not inferred from
stored role claims or a historical lease.

| From | To | Conditions |
|---|---|---|
| QUEUED / RETRY_WAIT | RUNNING | Due, current authority/source, attempt budget, no other RUNNING job for company |
| RUNNING | RUNNING | Previous lease expired; reclaim allocates a new token and increments attempt and generation |
| RUNNING | RETRY_WAIT | Current live lease; explicitly retryable error; attempts remain |
| RUNNING | RECONNECT_REQUIRED | Current live lease; reconnect required; attempts remain |
| RECONNECT_REQUIRED | QUEUED | Explicit reauthorized resume; budget/source still valid; no counter reset |
| RUNNING | SUCCEEDED | Current live lease and complete reconciled bundle in the same transaction |
| RUNNING | FAILED | Reconciliation/validation failure, nonretryable error or exhausted attempts |
| RUNNING | CANCELLED | Explicit cancellation with the current live lease |
| Expired RUNNING or due QUEUED/RETRY_WAIT | FAILED | Already exhausted; no further lease or attempt allocated |
| SUCCEEDED / FAILED / CANCELLED | None | Terminal; submit a new authorized job rather than resetting history |

Claims use cryptographic UUIDs, `generation + 1` and `attempt + 1` in one UPDATE.
Generation uses bigint throughout. There is no heartbeat, lease extension, counter
reset, retry-budget edit or terminal-job restart API. The original SQL CHECKs and
partial unique company-running index remain defense-in-depth.

The lease is 120 seconds. Retry backoff starts at one second, doubles by attempt,
and is capped at five minutes. Maximum attempts remain the job's configured
budget (1–10), not a new counter. Reconnect is never automatic and does not change
provider credentials.

A queued job for a company with another RUNNING job is not claimed, even if that
other job is expired; explicitly reclaim/close the expired job first. No automatic
queue scanner or expired-job sweep was enabled.

## Bounded publication and expiry policy

Provider requests and potentially large validation work are outside publication
transactions. The caller's bundle is cloned before the first await to prevent
mutation between validation and insertion.

Publication policy:

- At entry, require **more than 7 seconds** remaining on the exact current
  lease tuple.
- Use a **5-second application transaction budget**, checked around each SQL
  operation and before COMMIT. A watchdog destroys the transaction's connection
  rather than returning an open transaction to the pool.
- PostgreSQL transaction-local safeguards: 500ms lock timeout, 4500ms statement
  timeout, 1000ms idle-in-transaction timeout.
- Hold the job/authority/source locks until transaction completion. A concurrent
  claimant cannot supersede this publisher while those locks are held.
- After all inserts and sealing, check the database time again and require
  `lease_expires_at > clock_timestamp()` in the final fenced job UPDATE.
- If expiry occurs during body execution, the final check fails and the whole
  publication rolls back. The old worker cannot mark failure using its expired
  token either; reclamation owns subsequent progress.

**Commit boundary:** authority is linearized at the final successful locked
database validation. If the lease expires after that validation but while COMMIT
is completing, this already-authorized locked publisher may finish. That is not
permission for an expired worker to start publication or for a superseded worker
to commit. The job lock prevents simultaneous takeover.

This is **not a strict wall-clock final-COMMIT deadline guarantee**. PostgreSQL 16
has no unconditional total-transaction deadline hook. Event-loop pauses, network
loss and server cleanup can delay physical rollback beyond the application budget;
statement/idle timeouts provide server-side bounds on their respective phases.
A deferred expiry trigger can add checks but may be flushed early, so cannot
prove a stronger final-COMMIT guarantee. The proposed success trigger adds a
further lease check when it evaluates; it does not eliminate this distinction.

If a connection fails or times out after COMMIT is submitted, the command returns
`COMMIT_OUTCOME_UNKNOWN`, not known failure or success. **No automatic retry**
occurs. Reauthenticate and use `outcome()` to inspect the durable status, attempt
and generation before deciding what to do. It does not expose a live lease token.
No provider work should be repeated solely because the COMMIT reply was lost.

## Complete bundles and financial preservation

For each statement-specific job:

- P&L: current month, prior month, prior year, and fiscal YTD.
- Balance Sheet: one month-end AS_OF statement.
- Periods must be exactly the expected set, with no duplicates, omissions or
  substituted periods; source currency, accounting basis and fiscal start agree.
- Every snapshot must be `RECONCILED`. `UNSUPPORTED`, `UNRECONCILED`, and
  `NO_ACTIVITY` do not mark this worker's job SUCCEEDED.
- This strict NO_ACTIVITY rule does **not** change legacy Management P&L empty
  report behavior or reinterpret missing native totals as zeros.
- Source headers must match report name, basis, currency, dates and source time.
- Normalized account/system/control row kinds and identities are checked.
  Controls use exact eight-decimal bigint arithmetic, no floating-point rounding.
  P&L native net income and Balance Sheet asset/liability/equity controls must
  agree with normalized accounts and with reported native control values.

Within one transaction the adapter:

1. Creates an authorized `QBO_FINANCIAL_STATEMENTS` execution run.
2. Inserts all new snapshots and lines, assigning contiguous ordinal slots and
   the parent's exact expected count. Tenant/job/source identifiers come from
   the locked job, not the supplied statement.
3. Lets existing INSERT triggers assign source hashes and ingest xid values.
4. Flushes `fin_snapshot_seal` constraints.
5. Independently queries the **stored** complete bundle for this exact attempt,
   lease ID/generation and current ingest transaction. Historical attempts or a
   different tenant cannot satisfy the gate.
6. Marks the run and job successful in the same atomic commit.

The adapter never updates/deletes a historical statement or replaces a last-good
pointer. Interrupted writes, failed sealing, partial bundles and expired leases
cannot commit partial publication through this service. A later explicit
`fail()` only changes the current fenced job; previous usable statements remain.
The existing legacy retrieval/service code was not modified.

There is deliberately no provider fetching/normalization implementation or
unattended worker identity in this change. A future trusted normalizer must prove
that normalized values actually correspond to QBO rows/native totals. Header and
arithmetic validation cannot prove provider authenticity or parser correctness.
A future reader of these new tables must select complete successful bundles,
not merely the latest job, and must retain the existing reader authorization.

## Proposed database changes — not executed

File: `docs/sql/financial-worker-safety.proposed.sql`

SHA-256:

`058f36d525b3a8967d44b6b2856f894911430b5a21bdba34bb83834e32d5f1ad`

This is an **incremental defense-in-depth proposal**, to follow—not replace—the
corrected base schema. It contains:

- A new state-guard function and BEFORE INSERT/UPDATE trigger, enforcing queued
  initialization, immutable retry budget, advancing claim sequences, bounded
  live leases, allowed transitions and terminal-job protection.
- A new deferred success-bundle function/constraint trigger, requiring the
  exact current-attempt reconciled bundle before success can commit.

No tables, columns, domains, enum values, existing trigger/function definitions,
keys, indexes or Drizzle declarations change. The original identity/sealing/
immutability functions remain installed.

The proposal retains an intentional exception blocker and final ROLLBACK. It is
outside migration runners. Static tests verify its guard and four CREATE
statements, **not PostgreSQL syntax/function compilation or behavior**.

Until separately approved and applied, database-level direct-DML bypass of the
new worker state machine remains possible to other privileged writers. The
inactive service enforces the worker policy; this is not a claim that the
unmodified base SQL independently enforces every new rule.

The corrected base remains unchanged:

`9aa325a67d3ca5d36ec3aab748be67b631571436e0fcc25d097e8165fe9f8ed0`

## Tests and evidence

Commands:

```sh
pnpm --filter @workspace/db test:worker-safety
pnpm run typecheck
pnpm --filter @workspace/db test:financial-types
pnpm --filter @workspace/db test:financial-schema
pnpm --filter @workspace/db test:financial-offline
```

Final outcomes:

- **26 worker-safety tests PASS**, zero failures.
- Full workspace TypeScript and financial schema compile contracts PASS.
- Hash-pinned Drizzle compatibility PASS: 4 tables, 97 columns, 60 checks,
  12 FKs, 7 unique constraints, 13 indexes, 2 domains; all 18 legacy table
  declarations unchanged.
- Existing offline regressions: **12 PASS** (financial report shapes and
  reconciliation, rendered empty P&L state, navigation and company selection).
- Whitespace and runner syntax checks PASS.

Worker suite coverage:

- Concurrent model claims; active-lease rejection; expiry and reclamation;
  fresh IDs and monotonic attempt/generation; wrong token/attempt/generation.
- OWNER/ADMIN vs MEMBER/revoked/forged/foreign access; changed source or authority.
- Backoff, pinned basis, exhausted retries, reconnect resume and terminal states.
- Complete P&L/BS success; duplicate/missing/mixed/fiscal-period/header failures.
- Unsupported/unreconciled/no-activity denial; forged reconciliation labels,
  precision errors and failed Balance Sheet equation.
- Partial insert, sealing failure, in-transaction expiry and interrupted
  transaction rollback, retaining last usable model history.
- Parameterized SQL contract for current-authority row locks, SKIP LOCKED,
  company/realm advisory locks, claim CAS and final completion CAS.
- Stored bundle mismatch; driver interruption at line insert/seal/completion;
  final CAS expiry failure; lost COMMIT response; connection destruction at the
  publication budget; timeout during rollback without double-release;
  reauthorized outcome inspection.

Evidence:

- `generated-artifacts/financial-worker-safety/test-results.txt`
- `generated-artifacts/financial-worker-safety/proposal-review.json`

**Coverage distinction:** concurrency/rollback preservation tests use an explicit
in-memory transaction model. SQL adapter tests use a recording fake client with
injected responses/failures. These are not PostgreSQL integration tests, actual
lock contention tests, real disconnect/rollback proof, live Clerk session tests,
or actual QBO authorization. No database was opened. A type-only pg import
initially required a shared type re-export; the final workspace check passes
without adding a dependency.

## Required approval-gated verification before activation

1. Review this strict reconciliation and lease-expiry policy, and the complete SQL
   proposal. Decide explicitly whether verified NO_ACTIVITY should ever qualify
   as successful under a future policy; do not silently loosen this implementation.
2. Approve a disposable PostgreSQL-only rehearsal of the exact candidates. Compile
   the new functions/triggers and exercise two real clients for concurrent
   same-company claims, current-source/membership revocation locks, stale/expired
   tokens, attempt exhaustion, savepoints, early constraint flushes, partial
   bundles, source identity changes, rollback and ambiguous COMMIT recovery.
3. Verify preserved base-table data/keys/history and ordered FK/domain/generated/
   trigger metadata. Re-run the corrected early-flush/ordinal/count-pin tests.
4. Review the execution copy and checksum. Applying the base or new proposal,
   schema push, worker routing/activation and any production work remain outside
   this approval.

**Stopped for review. No database execution or deployment has been authorized.**
