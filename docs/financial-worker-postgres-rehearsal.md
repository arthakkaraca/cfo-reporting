# Financial worker safety — isolated PostgreSQL rehearsal

## Decision summary

**29 distinct verification groups PASS; zero unresolved failures.**
The approved base and worker proposals installed successfully in private
PostgreSQL 16.10, and the tested functions/triggers behaved as intended.
No product SQL or application code corrections were required by these tests.
This is acceptance evidence for the tested scenarios, **not approval to install
the proposals in shared development or production or to activate workers**.

The initial expanded run passed 28 groups and failed one test-harness assertion:
the test expected `UNRECONCILED` but the service correctly returned
`RECONCILIATION_REQUIRED`. The assertion was corrected; a fresh isolated,
quality-only follow-up passed that group's three rejected quality statuses and
incomplete-bundle case. Previously passing groups were not rerun unnecessarily.

An earlier harness setup assertion counted 22 rather than 18 baseline tables
because bundled module exports were getter properties. Copying those exports
before excluding the four pending tables corrected the synthetic baseline.
That instance was also stopped and deleted. Neither issue was a database
integrity failure or a change to the approved proposals.

## Scope, isolation and reproducibility

- Baseline: **offline reconstruction** of the repository's 18 legacy Drizzle
  tables plus synthetic organizations, users, memberships, companies,
  integrations, dummy QBO records and legacy snapshot sentinels.
- This was **not a copy of live database contents** and does not demonstrate
  compatibility with an unknown deployed catalog or real company history.
- Each instance used `initdb` under a new mode-0700 temporary directory.
- PostgreSQL listened only on its private Unix socket; TCP was disabled.
- Client/pool configuration supplied that socket explicitly. No shared database
  URL, environment connection configuration, or managed database callback was
  used. Child commands received a credential-free allowlisted environment.
- No Clerk or QBO network calls. The actual worker service/SQL adapter was
  exercised with synthetic Clerk user IDs and current database membership.
  Interactive Clerk verification remains outside this rehearsal.
- All private PostgreSQL instances were stopped and their directories removed.
  No shared development or production connection/data was touched.

Rehearsal harness:
`lib/db/development/worker-safety-clone-rehearsal.cjs`

Explicit execution command, for a **separately approved** future repeat only:

```sh
node lib/db/development/worker-safety-clone-rehearsal.cjs --approved-isolated-clone
```

The harness contains no application startup hook or scheduled execution.

## Hash verification and execution copies

Both original hashes were checked **before starting PostgreSQL**, then checked
again in the main verification run. Original proposal files remain unchanged.

| Original proposal | Approved SHA-256 |
|---|---|
| `docs/sql/phase-2a-financial-statements.corrected.proposed.sql` | `9aa325a67d3ca5d36ec3aab748be67b631571436e0fcc25d097e8165fe9f8ed0` |
| `docs/sql/financial-worker-safety.proposed.sql` | `058f36d525b3a8967d44b6b2856f894911430b5a21bdba34bb83834e32d5f1ad` |

Separate ignored execution copies removed only the deliberate blocking DO
statement and changed final `ROLLBACK` to `COMMIT`. They retained the transaction,
timeouts and approved DDL bodies:

| Clone-only execution copy | SHA-256 |
|---|---|
| Base | `173d26448c63611c38d78c860bea5e335432c3d0fd2c5f6325171e4e876c803a` |
| Worker | `8abff25d4362248c467d85dfc49bc6ff40d64ed511fa5b6fe06304036bcb1912` |

These copies are rehearsal artifacts, **not newly approved shared-database
migrations**. Each private run installed base first, worker second.

## PASS/FAIL details

| # | Verification group | Result |
|---|---|---|
| 1 | Proposed functions/triggers install; enabled worker/sealing triggers; base domains and six-column line FK retained | PASS |
| 2 | Separate backend PIDs, held row lock plus SKIP LOCKED; concurrent actual service claims yield one lease | PASS |
| 3 | Parallel jobs for one company cannot both enter RUNNING | PASS |
| 4 | Expired reclaim advances attempt/generation, changes UUID and rejects previous token | PASS |
| 5 | Nonadvancing generation, live lease edits and terminal restart blocked | PASS |
| 6 | Retry delay enforced, fresh retry generation, attempt limit terminal, budget immutable | PASS |
| 7 | Expired exhausted job becomes FAILED without another attempt | PASS |
| 8 | Reconnect resume requires explicit operation; counters preserved and next claim advances | PASS |
| 9 | MEMBER, revoked membership, foreign-firm identity and another requester cannot execute job | PASS |
| 10 | Current ADMIN original requester can publish | PASS |
| 11 | Changed realm/source hash blocks claim and publication without selecting credentials | PASS |
| 12 | Concurrent membership revocation and realm UPDATE time out while authority/source share locks held; revocation works afterward | PASS |
| 13 | Actual P&L four-slot reconciled bundle commits SUCCEEDED with four snapshots | PASS |
| 14 | Actual month-end Balance Sheet bundle commits SUCCEEDED with one snapshot | PASS |
| 15 | Direct premature SUCCEEDED with no bundle rejected at deferred COMMIT; job remains RUNNING | PASS |
| 16 | Partial writes roll back; partial P&L cannot succeed even after early snapshot-seal flush | PASS |
| 17 | Failed reconciliation refresh preserves prior successful new-format snapshots exactly and legacy sentinel | PASS |
| 18 | Exception after inserts/sealing rolls back snapshots, lines and sync run | PASS |
| 19 | Lease expiry during body rejects completion and rolls back inserted bundle | PASS |
| 20 | Expiry after success UPDATE but before deferred final check rejects COMMIT; durable state inspected | PASS |
| 21 | Early successful final validation then expiry allows locked commit; second connection cannot take job | PASS |
| 22 | Snapshot and line UPDATE/DELETE rejected as append-only | PASS |
| 23 | Original proposal hashes and original legacy sentinel row preserved | PASS |
| 24 | Database seal independently rejects forged P&L net income and Balance Sheet equation | PASS |
| 25 | UNSUPPORTED, UNRECONCILED, NO_ACTIVITY and incomplete input never succeed | PASS after harness-only assertion correction |
| 26 | Cross-organization/company job insert fails actual composite foreign key | PASS |
| 27 | Expired direct completion and superseded lease snapshot insert rejected by database triggers | PASS |
| 28 | Duplicate/out-of-range lines after early sealing fail; savepoint recovery retains original cardinality and permits valid commit | PASS |
| 29 | Actual PostgreSQL backend termination before COMMIT rolls back new snapshots/lines/run, leaving prior job state | PASS |

Short leases (30–250 ms) were inserted through allowed raw claims solely for
expiry probes; normal service claims used the implemented 120-second leases.
Expiry-at-final-validation probes deliberately bypassed the service's seven-second
opening reserve through the lower transaction interface, to exercise defense-in-
depth behavior inside PostgreSQL. This does not activate a shorter lease policy.

## PostgreSQL and client error log

Canonical main-run and focused-follow-up structured evidence contains **23
observed error events**, all attributable to intended negative tests or the
deliberate backend termination:

| SQLSTATE | Events | Meaning |
|---|---:|---|
| `P0001` | 15 | Deliberate trigger exceptions: invalid claim/budget, incomplete bundle, expired publication/completion, append-only history, failed native reconciliation |
| `55P03` | 2 | Expected lock timeouts during concurrent revocation/source change |
| `23503` | 1 | Cross-tenant composite foreign key violation |
| `23505` | 1 | Duplicate line ordinal |
| `23514` | 1 | Out-of-range line ordinal |
| `57P01` | 1 | Deliberate backend termination |
| No SQLSTATE | 2 | Client-side connection termination observations |

The full raw server log also retains errors from the earlier successful
23-group run: **34 ERROR/FATAL server entries total**. It is intentionally not
deduplicated. SQL text, constraint details and PL/pgSQL context are retained.
The focused quality follow-up generated no PostgreSQL errors because it rejected
invalid input before issuing publication SQL.

Artifacts under `generated-artifacts/financial-worker-pg-rehearsal/`:

- `results.json`: expanded run, including the corrected-in-follow-up assertion.
- `quality-followup/results.json`: passing focused follow-up.
- `consolidated.json`: final deduplicated 29-group results and limitations.
- `postgresql-errors.json`: main-run detailed structured events.
- `all-postgresql-errors.json`: canonical main/follow-up events.
- `postgres.log`: all raw main/preliminary server messages.
- `postgresql-error-log.txt`: combined raw server logs for download.
- `full-report.txt`: this report plus final results and structured errors.
- Separate `*.clone-only.sql` execution artifacts, not original proposals.

## Lease-expiry policy confirmed

1. Service publication normally requires more than seven seconds remaining,
   with a five-second application transaction budget plus SQL statement, lock
   and idle-in-transaction timeouts.
2. Current lease tuple and current authority/source are locked and checked.
   Expiry during body execution fails final completion and rolls back.
3. By default, the new deferred success trigger checks expiry at COMMIT.
   If the lease expires between the final UPDATE and that trigger's evaluation,
   COMMIT fails. The adapter conservatively reports `COMMIT_OUTCOME_UNKNOWN`;
   fresh-authorized durable outcome inspection is needed, even when this test
   can independently observe that PostgreSQL rejected the transaction.
4. A deferred trigger can be explicitly flushed. After all final checks have
   passed while the lease is live, expiry while the already-locked transaction
   finishes does **not** imply rollback. The two-connection test demonstrated
   that this commit can succeed while takeover remains blocked.
5. Therefore this is **not a strict wall-clock final-COMMIT deadline guarantee**.
   PostgreSQL row locks prevent takeover, not passage of time. Network loss,
   event-loop pauses and COMMIT acknowledgement uncertainty remain relevant.

## Recommendations and remaining risks

- **No SQL correction required by the tested cases.** Keep both original hashes.
  Do not treat this as permission to migrate or activate anything.
- Review and explicitly accept the expiry linearization policy above. A strict
  COMMIT-time expiry requirement would need a different reviewed design, not
  merely another deferred trigger.
- Rehearsal ran as the private cluster owner, not a constrained production role.
  Triggers are not protection against superuser/owner disabling or TRUNCATE;
  least-privilege deployment remains separate work.
- Real PostgreSQL membership/source locks were tested, but actual Clerk session
  verification, concurrent live reconnect/refresh, QBO parsing/authenticity,
  provider rate limits, unattended identity and production-scale timing were
  not exercised.
- Both numeric domains and the six-column relationship survived installation.
  The prior offline Drizzle audit remains complementary; this rehearsal did
  not regenerate or apply a Drizzle diff or validate an unknown live catalog.
- Preserve the full test evidence. Generated artifacts are ignored and should
  be retained separately if needed for an external review.
- Future new-table readers must choose complete successful bundles and retain
  company authorization; this rehearsal does not introduce a reader or change
  existing Management P&L retrieval.

## Changes and stop boundary

Added only the standalone rehearsal harness and this report. Generated evidence
is ignored. Approved SQL, worker implementation, Drizzle declarations and active
application behavior remain unchanged. No shared development/production migration,
schema push, live QBO request, schedule activation, publishing or deployment.

**Stopped after isolated rehearsal; awaiting separate approval.**
