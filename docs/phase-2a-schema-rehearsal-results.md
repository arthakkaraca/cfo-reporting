# Phase 2A financial schema — isolated rehearsal findings

## Decision: isolated rehearsal passed; application migration is not approved

The user explicitly approved an isolated development-only rehearsal of proposal
SHA-256 `bd40ba28a7b9455fb8ba2eb968db54d2a684d4f435a313f97524e7133743f119`.
That version compiled, but a behavioral test demonstrated a sealing bypass.
The user subsequently explicitly approved the amended exact proposal for
another isolated development-only rehearsal. The amendment now passes its
regression and the complete behavior/concurrency suites.

Approved and rehearsed current proposal SHA-256:
`61586ce58654cbda041bd3e68c3007f224ecfb9a765350fa465f705e5795dc0c`.

No application schema migration, production access, publishing, provider calls,
or modification of existing application rows was performed.

The main project's separate historical report
`docs/phase-2a-rehearsal-results.md` records a prior original-hash failure.
Its ordinal-based alternative,
`docs/sql/phase-2a-financial-statements.corrected.proposed.sql`, has separate
approval and private-cluster rehearsal evidence in
`docs/phase-2a-corrected-rehearsal-results.md`. That evidence used an offline
synthetic baseline without shared-database access. The approval and passing
results here apply only to the main proposal hash above, not that alternative.
Neither rehearsal authorizes application migration; do not execute both
alternative proposals.

## Rehearsal isolation and preservation

`lib/db/phase2a-rehearsal.test.cjs` creates a randomly named disposable schema
inside a rollback-only development transaction. It clones all public application
tables using `LIKE INCLUDING ALL`, copies rows entirely within PostgreSQL, and
reconstructs foreign keys so that every cloned table references cloned parents.
Existing enum types are shared read-only. Private rows, credentials, and exact
numeric data are not exported to JavaScript or files.

The approved proposal's 30 CREATE statements are relocated into the disposable
schema. Only the review execution blocker and transaction envelope are bypassed
in memory. Every migration prefix is applied, original cloned rows and
constraint/index OIDs and definitions are checked after every statement, and
the prefix is rolled back. All 30 original prefixes and all 32 amended prefixes
compiled and rolled back successfully.

All public table row counts/fingerprints and original constraint/index
OIDs/definitions matched before rollback. Catalog comparison uses a fixed
search path because PostgreSQL deparses references differently depending on
visible schemas. After rollback the disposable schema was absent and public
keys/indexes were unchanged.

This is a development-catalog/data clone, not a production clone or approval
of a production upgrade path. A thrown test error also rolls back in `finally`.
Additional tests use committed **synthetic-only** fixtures in separate randomly
named development schemas, with no real application rows copied into committed
test storage. Those schemas are removed in `finally`. Actual backend termination
was tested for both uncommitted publication and partial clone DDL.

## Verified behavior in the approved original

91 positive/negative behavioral checks passed. A 92nd diagnostic successfully
reproduced the defect below, and the suite intentionally exited nonzero.

- PostgreSQL DDL and invoked PL/pgSQL trigger compilation.
- Exact eight-place source decimals and integer bounds; rejected excess
  fractional places, overflows, NaN and infinities; calculated amount bounds.
- Company/firm, Integration/Company/provider, requester, schedule/source/authorizer,
  snapshot/job/basis/month, execution run and line-parent scope.
- Required scheduled-job fields prevent nullable composite-FK bypass.
- One running job per Company, request deduplication and per-attempt period
  uniqueness.
- Monthly, fiscal-YTD and Balance Sheet as-of semantics; prior-year facts in 1899.
- Usable header requirements; no-activity native flag, nonzero activity rejection,
  and preservation of absent native monetary controls as NULL.
- Native P&L controls, native-versus-calculated differences, Balance Sheet
  equation and required asset/liability-equity controls, supported system equity.
- Deferred rejection of incomplete snapshots; duplicate account/control rejection.
- Expired, stale-token, stale-attempt, stale-generation and stopped-worker
  publication rejection; newer generation fences the original worker.
- Membership downgrade/deletion prevents publication; ADMIN remains authorized;
  historical publication does not prevent later membership deletion.
- Reconnected realm rejection, run-type/Integration/requester rejection.
- Snapshot and line UPDATE/DELETE rejection, orphan-line rejection, immutable job
  identity and basis, and nondecreasing fencing counters.
- Canonical JSONB hash and generated control differences.

## Blocking defect: early-seal bypass

Reproduction, entirely within a rolled-back test fixture:

1. Insert a RECONCILED P&L snapshot with expected line count 2.
2. Insert its account and matching native net-income control.
3. Execute `SET CONSTRAINTS ALL IMMEDIATE`; the parent seal passes.
4. Insert a third account line for 999 in the same transaction.
5. Force constraints again: no parent event remains queued, so no seal runs.

The extra line is accepted even though the snapshot still claims two lines and
its native net-income control no longer matches its accounts. The existing
creation-transaction line guard alone does not prevent this.

### Separately approved correction — rehearsed, not applied to the application

The review SQL now additionally includes
`financial_line_count_guard()` and the statement-level `fin_line_count_guard`
AFTER INSERT trigger, using a transition table. It rejects batches that would
exceed the parent's declared expected line count. Deferred sealing rejects too
few lines; count enforcement rejects extra lines; UPDATE/DELETE remain blocked.
Together these prevent later mutations invalidating an already-run parent seal.
Checking once per batch avoids a full count per inserted row.

The amended proposal retains the execution blocker and final ROLLBACK. The
second approval authorized only an isolated rehearsal, not its application.

## Amended-proposal verification — passed

`lib/db/phase2a-rehearsal.test.cjs` passed **93 behavioral checks**. The original
91 checks passed again; the early-seal bypass is now rejected, as are extra
lines inserted before the parent seal fires. All **32** DDL prefixes passed
compilation, preservation and rollback assertions.

`lib/db/phase2a-concurrency.test.cjs` passed **13** checks:

1. A later transaction cannot append lines to committed history.
2. COMMIT rejects an incomplete snapshot and preserves older committed history.
3. A busy source realm fails fast.
4. Publication locks membership against simultaneous downgrade.
5. Publication locks membership against simultaneous deletion.
6. A committed downgrade prevents subsequent publication.
7. Lease reclamation waits on the publication job-row lock.
8. A committed newer lease generation fences the original worker.
9. Publication holds both source-realm and connection-row protection.
10. A committed reconnect invalidates the previous source pin.
11. Lease expiry while waiting for membership is rechecked before insertion.
12. Terminating the fixture backend rolls back candidate publication.
13. Terminating the fixture backend rolls back partial DDL.

All disposable schemas were removed. Public rows, original keys and indexes
were unchanged. No live QBO calls or browser-authentication tests were needed.

## Drizzle review — completed with a fail-closed application push gate

`generateDrizzleJson` against the actual exported declarations contains only
`public.financial_report_snapshots`; none of the four new canonical tables has
a matching exported declaration. The installed Drizzle snapshot format has no
domain collection or trigger collection. Neither fact is evidence that Kit can
manage the complete SQL lifecycle.

`lib/db/proposals/financial-statements.cjs` supplies review-only candidate Drizzle
models directly from the exact proposed table/default/check/FK/index definitions.
Its narrow parser is not a migration runner and is not exported by the active
application schema. Unsupported domain/function/trigger objects remain owned
by the explicit SQL proposal, not silently approximated by Kit.

`lib/db/phase2a-drizzle.test.cjs` verified:

- Current-to-candidate generation has **29 additive statements**, no legacy
  table declaration changes and no DROP/TRUNCATE.
- Against the real isolated PostgreSQL clone: all canonical columns, SQL types,
  nullability, domain references, CHECK/UNIQUE/FK names, ordered FK source→target
  columns, referenced schema and delete/update actions match. Index names,
  ordered columns, uniqueness and partial-index presence match.
- Removing the candidate declarations generates DROP statements for **all four**
  canonical tables. This is a demonstrated destructive path, not a hypothetical.
- Read-only CLI introspection followed by diff generation produced **177**
  canonical statements, including **67** constraint replacements and **12**
  timestamp type changes. No canonical table/type/domain removal or numeric
  domain-column replacement was proposed. Domain CHECK definitions and trigger
  lifecycles still have no declaration representation. None of this diff ran.
- Programmatic Kit push inspection was unsuitable: the installed adapter drops
  bound introspection parameters. CLI pull was used instead; temporary generated
  schema files were removed. One test-owned clone left by that API's unhandled
  rejection was explicitly removed before continuing.
- The read-only guard in `lib/db/schema-push-guard.cjs`, called by
  `lib/db/drizzle.config.ts`, rejects ordinary, forced and direct configured Kit
  use if any canonical table or numeric domain is present in `public`.
  Guard tests covered both complete tables and residual domains alone.

**Do not apply the SQL and then run schema push.** A later, separately approved
application integration must deliberately own the complete domain/trigger
lifecycle and review generated changes rather than apply this noisy diff.
The candidate models remain inactive so merging this rehearsal cannot
accidentally install canonical tables. The guard covers the configured local
Kit path; it is not a substitute for reviewing Publish's independent diff or
preventing a privileged operator from bypassing the configuration.

Additional checks passed: `pnpm run typecheck:libs`,
`node lib/db/financial-migration.test.cjs`, and the read-only guard against the
unchanged development application schema.

## Reproduction

Run from the workspace root, development only. The flags and exact file hash are
required; a changed proposal is rejected before any database DDL.

```sh
node lib/db/phase2a-rehearsal.test.cjs --development-only \
  --approved-sha=61586ce58654cbda041bd3e68c3007f224ecfb9a765350fa465f705e5795dc0c
node lib/db/phase2a-concurrency.test.cjs --development-only \
  --approved-sha=61586ce58654cbda041bd3e68c3007f224ecfb9a765350fa465f705e5795dc0c
node lib/db/phase2a-drizzle.test.cjs --development-only \
  --approved-sha=61586ce58654cbda041bd3e68c3007f224ecfb9a765350fa465f705e5795dc0c
```

## Required before application or publishing — separate approval

1. Separately approve the application-database integration approach and exact
   execution artifact, including domain/trigger lifecycle management and an
   intentional transition from review-only to active declarations.
2. Review the actual application/Publish upgrade diff, never substitute the
   development clone for an exact published-schema/data rehearsal.
3. Keep real provider adapters, scheduler activation and financial ingestion
   behind their own feature scope and authorization. Test actual sandbox
   fixtures separately; synthetic database evidence is not live reconciliation.
4. Obtain explicit approval before application DDL, publishing or any production
   operation. No such approval was requested or inferred here.

The isolated schema-safety investigation is complete. The amended SQL passed
its integrity rehearsal. **No application migration or release is authorized.**
