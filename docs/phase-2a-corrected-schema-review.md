# Phase 2A — corrected SQL for review only

## Approval boundary

At initial preparation, the user approved **preparing corrected SQL only**. No SQL was submitted to any
database in this step, including compilation, rollback-only execution or a
disposable-clone rehearsal. No application code, Drizzle declarations, migration
runner, credentials, QBO connection or scheduled process was changed.

The user subsequently approved the exact corrected hash for a **physically
isolated PostgreSQL rehearsal only**, explicitly forbidding shared database
connections. That rehearsal is complete; see
`docs/phase-2a-corrected-rehearsal-results.md`. The application migration is
still not applied or authorized. The proposal file remains unchanged.

Complete alternative initial migration:
`docs/sql/phase-2a-financial-statements.corrected.proposed.sql`

Corrected SHA-256:
`9aa325a67d3ca5d36ec3aab748be67b631571436e0fcc25d097e8165fe9f8ed0`

This is a replacement **proposal**, not a patch to apply after the original.
Do not execute both files. Both remain outside migration runners and retain the
review-only exception and final ROLLBACK. The baseline of this ordinal review
was the original approved-rehearsal SQL:
`docs/sql/phase-2a-financial-statements.proposed.sql`

Original SHA-256:
`bd40ba28a7b9455fb8ba2eb968db54d2a684d4f435a313f97524e7133743f119`

The main proposal path was independently amended with a statement-level count
guard and separately approved/rehearsed under hash
`61586ce58654cbda041bd3e68c3007f224ecfb9a765350fa465f705e5795dc0c`.
See `docs/phase-2a-schema-rehearsal-results.md`. That amendment is not the
ordinal proposal reviewed here; preserve both sets of evidence and approvals.

## Exact schema correction

The snapshot's existing line-scope unique constraint becomes:

```sql
CONSTRAINT fin_snapshot_line_scope_uq UNIQUE
  (id, organization_id, company_id, integration_id, statement_type, expected_line_count)
```

Two required columns are added to the **proposed** line table:

```sql
line_ordinal integer NOT NULL,
snapshot_expected_line_count integer NOT NULL
  CHECK (snapshot_expected_line_count BETWEEN 1 AND 100100),
```

Its parent FK is extended, with immediate cardinality constraints:

```sql
CONSTRAINT fin_line_parent_fk FOREIGN KEY
  (snapshot_id, organization_id, company_id, integration_id, statement_type, snapshot_expected_line_count)
  REFERENCES public.financial_statement_snapshots
  (id, organization_id, company_id, integration_id, statement_type, expected_line_count)
  ON UPDATE RESTRICT ON DELETE RESTRICT NOT DEFERRABLE,
CONSTRAINT fin_line_ordinal_ck CHECK
  (line_ordinal >= 0 AND line_ordinal < snapshot_expected_line_count),
CONSTRAINT fin_line_ordinal_uq UNIQUE (snapshot_id, line_ordinal) NOT DEFERRABLE,
```

No function body, financial arithmetic, job/schedule definition, amount domain,
source identity rule, permission check or legacy-table definition changes.
Additional SQL comments explain the independent cardinality protection.

## Why this addresses the observed sequence

Let the immutable snapshot declare N lines.

1. The composite FK requires each line's count pin to equal that parent's N;
   a writer cannot invent a larger range or attach a different Company's line.
2. Each line occupies a distinct integer in `0 .. N-1`.
3. The existing deferred seal requires exactly N lines before it can pass,
   including for unsupported/unreconciled evidence.
4. After sealing succeeds, every allowed position is occupied.
5. A later insert must therefore duplicate a position, exceed the range, or
   misstate the parent count. Each is rejected by immediate constraints,
   regardless of `SET CONSTRAINTS`.
6. Existing snapshot/line immutability prevents freeing a position, changing N,
   or changing reconciled amounts. The transaction gate still rejects inserts
   from another transaction.

For N = 0, the parent remains valid for appropriate zero-line evidence, but no
line can satisfy the required positive count pin and matching parent FK.
Premature flushing before N lines exist must still fail completeness.

This was initially a design argument. The subsequently approved private-cluster
rehearsal exercised the invariant successfully; its exact coverage and
limitations are recorded separately. Trigger bypass, TRUNCATE and privileged
DBA writes remain outside the existing append-only guarantees.

## Normalizer contract and accounting compatibility

- First build the complete normalized line set for one snapshot, including
  ACCOUNT, SYSTEM and CONTROL rows; its total is N.
- Set the snapshot's `expected_line_count = N`.
- Supply ordinal `0 .. N-1` and `snapshot_expected_line_count = N` for every
  row. There are deliberately no defaults that could disguise missing metadata.
- Rows may be inserted in any order. At a successful seal all positions must
  exist; the normalizer should assign them deterministically for reproducibility.
- The ordinal is local to a snapshot. It is not a QBO account ID, source path,
  consolidation mapping, period key, or cross-revision matching key.
- The count pin is deliberate integrity metadata, not a second financial fact.
- Existing line keys, account/control uniqueness, native source paths, exact
  decimal amounts, currency, accounting basis and revisions remain unchanged.
- The existing 100,100-line cap remains. A single B-tree uniqueness constraint
  adds indexed insertion work and storage; no per-line full-report aggregate
  trigger is introduced.
- All four proposed canonical tables remain new. No existing
  `financial_report_snapshots`, Management P&L payload, account mapping, token,
  membership, or company definition is altered or backfilled.
- This does not add frozen management mappings, FX translation, intercompany
  elimination or other consolidation calculations.

## Verification performed and still required

Initial preparation checks, performed locally without database connections:

- Checked the original file hash.
- Compared the complete corrected SQL to the original: only the correction
  above and explanatory comments differ.
- Checked scope: the same four new tables, two domains and function bodies;
  no existing-table ALTER/DROP, COMMIT path or migration-runner changes.
- Checked the non-null six-column parent/child FK order and immediate ordinal
  constraints against the proposed unique key.

The previous rehearsal's **18 passed / 1 failed** results describe the
**original** SQL only. The corrected private-cluster results are separate:
33 validation checks passed and two worker-policy limitations were reproduced.
The original runner remains unchanged; the corrected harness emits a separate
temporary runner and uses no shared database connection.

The original acceptance checklist for the subsequently approved private
rehearsal was:

1. Supply the new metadata in every line fixture and rerun the complete prior
   preservation, authorization, arithmetic, concurrency and interruption checks.
2. Reproduce the original early-flush sequence and require rejection of its
   late line for every quality status.
3. Reject duplicate/negative/out-of-range/NULL ordinals, forged count pins,
   wrong-scope parent keys, and oversized counts.
4. Cover N = 0, N = 1, out-of-order insertion, missing final positions, early
   flushing with incomplete lines, and the maximum-count boundary.
5. Exercise immediate/deferred switching, an insert after a savepoint/rollback,
   multi-row INSERT, INSERT ... SELECT and ON CONFLICT DO NOTHING; a skipped
   insert must never bypass completeness or append beyond N.
6. Compile the full proposal, verify original application data/schema/keys and
   remove the disposable clone. Record a new exact approved SQL hash.

No application migration is authorized by this review package. Even a successful
future clone rehearsal would not authorize applying it to the application,
accessing production, publishing or activating jobs.
