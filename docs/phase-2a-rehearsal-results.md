# Phase 2A — isolated development rehearsal

**Historical result:** this document concerns only original hash
`bd40ba28a7b9455fb8ba2eb968db54d2a684d4f435a313f97524e7133743f119`.
The main proposal file was later amended, explicitly approved and successfully
rehearsed with a statement-level count guard. See
`docs/phase-2a-schema-rehearsal-results.md` for current results and hash.
The separate ordinal-based alternative has its own approved private-cluster
rehearsal evidence in `docs/phase-2a-corrected-rehearsal-results.md`; its
hash, isolation boundary and results must not be conflated with this history.

**Follow-up:** a corrected SQL proposal was subsequently prepared, without
execution, in `docs/sql/phase-2a-financial-statements.corrected.proposed.sql`.
See `docs/phase-2a-corrected-schema-review.md`. All results below concern the
original approved-rehearsal hash only. The separately approved corrected
private-cluster rehearsal is recorded in
`docs/phase-2a-corrected-rehearsal-results.md`; this original evidence is retained.

## Decision

**Do not apply the migration yet.** The approved proposal compiles, but the
rehearsal reproduced one statement-integrity defect. Final result: **18 checks
passed, 1 failed**. The runner deliberately exits nonzero for that failure.

Approved SQL file: `docs/sql/phase-2a-financial-statements.proposed.sql`

Unchanged SHA-256:
`bd40ba28a7b9455fb8ba2eb968db54d2a684d4f435a313f97524e7133743f119`

## Approval and isolation

The user approved **rehearsal only**, not application of a migration.

- PostgreSQL 16.10; development only.
- Reconstructed all **18 existing public tables**, their enums, actual column
  definitions/defaults, primary/unique/check/foreign keys and standalone indexes
  in a uniquely named disposable schema.
- Copied existing development rows server-side. Financial numbers and encrypted
  fields were never decoded, exported, logged or serialized through JavaScript.
  Fresh enum labels were cast into the clone's separate enum types.
- Verified cloned data fingerprints before adding any synthetic fixtures.
- Added a synthetic legacy `financial_report_snapshots` sentinel in the clone,
  including an exact large numeric JSON value, to exercise preservation even if
  the source has no report history.
- Extracted the **30 DDL statements** from the approved file into memory,
  changing namespace qualifiers only. The original file, execution blocker and
  final ROLLBACK remain unchanged.
- The clone alone was committed to permit real cross-transaction and two-client
  locking tests. Some synthetic job rows use RUNNING/QUEUED states; no worker or
  scheduler was launched.
- At completion, **all application rows, column definitions, original
  constraint/index OIDs and definitions matched the starting fingerprint**.
- The entire disposable schema was dropped and absence verified.
- No production access, application-schema DDL, QBO authorization, provider
  calls, publishing, actual scheduled jobs or persistent application fixtures.

## Passed

1. The original review-only execution blocker raises its intended exception.
2. All **31 interruption boundaries** (before DDL and after each of 30
   statements) roll back completely. Legacy row fingerprints, columns, original
   keys/indexes and their OIDs are unchanged after every DDL statement and
   rollback. No proposed tables, domains or functions remain after interruption.
3. Full ordered DDL installation compiles. All constraints/indexes validate,
   and cloned foreign keys and enum columns stay inside the clone.
4. Exact source decimals survive; excess precision, overflow, NaN and infinities
   are rejected rather than rounded.
5. Firm/Company/Integration ownership, QBO provider discrimination, idempotency,
   schedule-author identity and schedule-cycle uniqueness are enforced.
   Schedules default to disabled.
6. Monthly/current/prior-month/prior-year/fiscal-YTD P&L facts and exact native
   net-income controls seal successfully.
7. Separate Companies, realms, Cash/Accrual bases, currencies and historical
   revisions coexist.
8. Month-end Balance Sheet controls balance, including explicitly identified
   native system equity. NULL system-row section is rejected.
9. Invalid period/basis-header metadata is rejected. Unsupported evidence can
   retain unknown native currency/time without inventing values.
10. No-activity remains distinct from numerically reconciled native zero;
    nonzero activity cannot seal as no-activity.
11. Incomplete lines, mismatched controls and duplicate account/control keys
    are rejected in the normal deferred-sealing flow.
12. Wrong-firm line scope and wrong execution-run associations are rejected.
13. Revoked membership, stale/mismatched/expired lease and changed source realm
    prevent publication.
14. Job source/basis pins and nondecreasing attempts/lease generations hold.
15. Snapshot/line updates and deletes are rejected.
16. Hash/ingest transaction identity is database-assigned. A later transaction
    cannot append lines to a committed snapshot.
17. Two-client tests confirm publication blocks concurrent role revocation,
    connection-row mutation and lease takeover; the existing realm advisory
    namespace is shared, and SKIP LOCKED does not claim a locked job.
18. Original public application data/schema/key/index fingerprints match at
    the end of the rehearsal.

## Failed: early sealing permits an extra line

### Reproduction

Inside the clone, using an authorized requester, valid source and active lease:

1. Insert a reconciled P&L snapshot with `expected_line_count = 3`.
2. Insert Income 100, Expenses 30 and native Net Income control 70.
3. Run `SET CONSTRAINTS ALL IMMEDIATE`; current reconciliation succeeds.
4. Restore deferred mode and insert another Income line for 999, using a new
   line key/account ID.
5. Complete the synthetic job and COMMIT.

**Observed:** COMMIT succeeds. The snapshot has four lines although it declares
three, and its net-income control no longer reconciles to its account lines.

### Cause

The deferred sealing trigger is queued on **snapshot insertion only**. Explicit
constraint flushing consumes that event. A subsequent line insertion passes the
same-transaction gate but does not queue a fresh seal. Parent immutability and
cross-transaction insertion protection do not close this same-transaction gap.

This requires explicit early constraint flushing; the ordinary insert-all-lines
then-COMMIT path passed. Nevertheless, the database invariant is not reliable
against every valid transaction sequence and the migration should remain blocked.

### Recommended correction — not implemented or executed

Enforce bounded line cardinality independently of when deferred checks run:

- Add a required zero-based `line_ordinal` to each normalized line.
- Add a required parent-count pin such as `snapshot_expected_line_count`.
- Require `0 <= line_ordinal < snapshot_expected_line_count`.
- Require uniqueness of `(snapshot_id, line_ordinal)`.
- Extend the snapshot scope unique key and line FK to include the immutable
  parent's `expected_line_count`, preventing a forged larger limit.
- Keep existing completeness/reconciliation, append-only and transaction gates.

When the declared N lines have sealed, all N permitted ordinal slots are
occupied. An additional line then fails regardless of whether sealing was
flushed early. This avoids a per-line deferred trigger that repeatedly rescans
the entire report and could cause quadratic cost for large reports.

This changes the proposed new-table definitions and future normalizer input
contract, not existing financial calculations or legacy snapshots.
**A corrected SQL proposal needs review and separate approval before rehearsal.**

## Reproduction tooling and limitations

```sh
node --check lib/db/development/statement-rehearsal-helpers.cjs
node --check lib/db/financial-statements-rehearsal.test.cjs
node lib/db/financial-statements-rehearsal.test.cjs --approved-rehearsal
```

The runner verifies the exact approved file hash before connecting, refuses
production mode, and cannot run without its explicit rehearsal flag. It is not
registered with any build, startup, migration or worker command.

Initial harness setup required isolated-enum casts, canonical `search_path` for
catalog deparsing, and a separate cycle in the schedule-author negative fixture
so another unique constraint did not mask that FK. Those were harness fixes,
not changes to the approved SQL. The final run's only remaining failure is the
reproduced early-sealing defect above.

This is an exact **development** schema/data clone, not a production clone.
It does not validate Publish's generated production diff, a financial adapter,
live Intuit responses, a scheduler implementation or a signed-in browser flow.
