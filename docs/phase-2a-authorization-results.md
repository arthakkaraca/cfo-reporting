# Phase 2A — development authorization hardening

**Follow-on rehearsal:** the user subsequently approved an isolated development
clone only. The unchanged DDL compiles, but one integrity test fails; see
`docs/phase-2a-rehearsal-results.md`. No application migration was applied.

## Scope and safety

**Later schema rehearsal:** The original proposal hash below was approved only
for an isolated development rehearsal. That rehearsal found a sealing bypass.
The user then explicitly approved the corrected exact proposal for another
isolated rehearsal, which passed. See `docs/phase-2a-schema-rehearsal-results.md`
for the current hash, verification and remaining application-migration gate.
The authorization results and original-phase history below are unchanged.

Authorization hardening is implemented. The additive statement schema remains
**proposed, not applied to the application schema**. No production access,
publishing, live QBO authorization, scheduler activation, schema push, or
application migration execution occurred.
No Clerk Organizations, RLS, dependencies, or production credentials were added
or changed.

Complete SQL: `docs/sql/phase-2a-financial-statements.proposed.sql`.

SHA-256 of that exact review file:
`bd40ba28a7b9455fb8ba2eb968db54d2a684d4f435a313f97524e7133743f119`.

The review file contains an unconditional execution blocker and final ROLLBACK.
It must not be treated as an executable, approved migration. Removing those
guards and applying DDL requires separate explicit approval.

## Implemented authorization changes

1. **MEMBER reporting reads:** assigned templates are read without provisioning,
   upgrades, renames, or assignment writes. An uninitialized Company returns
   `template.initialized: false`, empty hierarchy and empty template ID, with a
   visible setup-required message. Saved accounts remain readable. The empty
   string is a presentation sentinel, never used as a PostgreSQL UUID predicate.
   OWNER/ADMIN initialization and hierarchy upgrades remain authorized.
2. **Provisioning boundary:** `ensureReportingTemplate` independently requires
   OWNER/ADMIN, including when called outside Chart of Accounts.
3. **Connection status:** `getQboCompanyStatuses` only reads local metadata.
   Expired access tokens do not trigger refresh, credential rotation or writes.
   Stored reconnect state or expired refresh tokens still show reconnect needed.
   Authorized explicit sync/refresh operations retain their token refresh logic.
4. **Connection identity:** independently checks Company authorization, then
   queries through Company/Integration with explicit firm, Company and QBO
   provider predicates. The internal realm identifier is not exposed to clients.
5. **First owner:** Clerk still verifies identity and PostgreSQL still determines
   memberships and roles. Empty-environment bootstrap is disabled unless
   server-only `CFO_FIRST_OWNER_CLERK_USER_ID` designates that exact verified
   identity. The existing transaction/advisory lock remains. Neither an
   undesignated user nor a designated user in an already-existing firm is
   automatically enrolled or promoted. Existing memberships remain unchanged.
   No workspace environment value was configured by this phase.

## Authorization tests — passed

`lib/authorization-hardening.test.ts` passed eight groups against random,
test-owned development fixtures:

1. Bootstrap policy rejects missing, wrong and malformed designations.
2. MEMBER reads of uninitialized P&L and Balance Sheet do not provision anything.
3. OWNER/ADMIN can initialize existing reporting templates.
4. MEMBER reads do not upgrade legacy defaults or change hierarchy/assignments.
5. ADMIN can still upgrade shared defaults.
6. Status reads for all three roles make zero provider calls and preserve the
   complete stored connection rows, including expired credentials.
7. Direct identity-helper calls reject wrong-firm/malformed Company access,
   distinguish two mocked realms/integrations, and return NULL for an authorized
   unconnected Company.
8. Tenant resolution retains persisted OWNER/ADMIN/MEMBER roles; a new
   designated identity is persisted without joining an existing firm.

The targeted authorization test made **zero provider calls**. Cleanup removed
its own Companies, connections, templates, memberships, firms and users.
No Clerk development identities were created.

The actual empty-database owner-creation/concurrency branch was not executed:
the test does not delete existing firms or consume real owner onboarding.
Its designation policy and existing-firm non-enrollment path were tested.

## Existing functionality — regression tests passed

- QBO persistence: distinct realms, encryption, independent reconnect,
  refresh/reconnect/first-link locking, transient failures and revoked tokens.
- Accounting: pagination, exact decimals, account history, retained mappings,
  transactions, explicit 401 refresh, shared templates and role boundaries.
- Statement reporting: default upgrades, pinned/custom templates, P&L/Balance
  Sheet mapping isolation, legacy mappings, bulk validation and composite keys.
- Financial actuals: fiscal periods, exact decimals, native reconciliation,
  Company/firm isolation, immutable failure preservation and unchanged accounts
  and mappings. Existing `financial_report_snapshots` readers/writers remain.
- Integration isolation: provider-neutral Company summaries, association
  integrity and MEMBER mutation denial.
- All six reporting-selection/workspace-navigation unit tests.
- CFO Reporting TypeScript check.
- Optimized Next.js build, including all existing route compilation.
- Development workflow restart and public landing-page screenshot smoke check;
  only the expected Clerk development-key warning was observed.

Provider interactions in the broader regression suites use **mocked responses**.
They are not interactive Intuit authorization or validation against real books.

## Reproduction

From the workspace root:

```sh
pnpm --filter @workspace/cfo-reporting run typecheck
pnpm --filter @workspace/cfo-reporting run build
pnpm --filter @workspace/cfo-reporting exec tsx --test \
  lib/reporting-company-selection.test.ts lib/workspace-navigation.test.ts

# Repeat with the other test paths listed above as desired.
artifacts/api-server/node_modules/.bin/esbuild \
  artifacts/cfo-reporting/lib/authorization-hardening.test.ts \
  --bundle --platform=node --format=cjs --conditions=react-server \
  --outfile=artifacts/cfo-reporting/.local/phase2a-authorization-hardening.cjs
node --conditions=react-server \
  artifacts/cfo-reporting/.local/phase2a-authorization-hardening.cjs
```

## Compatibility and remaining risks

- New empty environments require explicit, operator-controlled bootstrap
  designation. Existing firms are unaffected. Invitations/role-management UI
  remain out of scope; missing membership still returns 403.
- OWNER/ADMIN reads retain authorized template provisioning. Only MEMBER reads
  are made strictly nonmutating in this phase.
- Status no longer proactively discovers remote token revocation. Its legacy
  `refreshUnavailable` field remains false because no refresh was attempted.
  Remote revocation is discovered on an authorized provider operation.
- MEMBER read consumers must tolerate the documented uninitialized hierarchy;
  the existing UI now does. Previously saved mappings are not repaired/deleted.
- At the authorization handoff, schema validation was static/catalog inspection
  only. The subsequent approved clone rehearsal compiles the DDL and tests
  deferred triggers, leases, rollback and interruption. Its early-sealing failure
  blocks application; the corrected SQL still needs review and approval.
- Keep the legacy snapshot model unchanged. Prepare matching Drizzle declarations
  and inspect its migration diff before any later schema push; do not let old
  declarations propose dropping new tables or changing numeric domain types.
- Historical native facts do not freeze management mappings or implement group
  consolidation, FX, ownership or eliminations.
- The proposal explicitly labels new facts QBO_SANDBOX. Production ingestion
  needs separate source-environment identity/adapter review.
- No live two-sandbox authorization or signed-in browser journey was performed
  in this phase. Automated regression coverage is not that evidence.
