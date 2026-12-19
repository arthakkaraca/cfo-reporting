# Multi-company connection management — Phase 1

## Existing architecture

- Clerk verifies the server session. PostgreSQL `users`,
  `organization_memberships`, and `organizations` determine firm access and
  OWNER/ADMIN/MEMBER permissions. This is the existing application membership
  model, not a migration to Clerk-native Organizations.
- An organization owns Companies. Companies own provider-neutral Integrations.
  A QuickBooks connection belongs to one Company and one QBO Integration.
- Each QBO connection has its own encrypted access/refresh credentials.
  AES-256-GCM associated data binds encryption to the Company.
- OAuth state is single-use and bound to the verified user, organization, and
  optional target Company. Connecting a new realm without a target creates a
  new Company. Authorized reconnection reuses the existing Company/Integration.
- The realm advisory lock and Company/connection locks serialize first links,
  reconnects and token rotation. A conflicting realm is rejected before the
  token acquisition callback runs.
- QBO realm uniqueness is global, not merely per organization. A realm already
  linked elsewhere cannot be duplicated, including when reconnection is needed.
  This stricter existing policy was deliberately retained.
- Financial snapshots have Company + organization and Integration + Company
  foreign keys. Report reads authorize the Company first and use saved,
  connection-specific source snapshots. Account mappings remain Company-scoped.

The development schema was inspected directly, including live foreign keys and
unique constraints. Read-only integrity queries found zero duplicate realms,
invalid connection associations, or invalid snapshot associations.

## Changes

- `artifacts/cfo-reporting/lib/companies.ts`: adds the latest successful
  `QBO_CHART_OF_ACCOUNTS` run time to the safe Company metadata. Failed runs,
  unrelated sync types, and incomplete timestamps do not count. The query joins
  through the authorized organization's Companies.
- `artifacts/cfo-reporting/components/companies-view.tsx`: shows **Last account
  sync**, **View Reports**, existing Connect/Reconnect forms, and an OWNER/ADMIN
  **Sync accounts** control. A new-company connection still omits the target
  Company; a targeted connection/reconnection retains its Company ID.
- `artifacts/cfo-reporting/components/company-sync-button.tsx`: adds compact
  presentation and configurable labels, reusing the existing account sync API.
- `artifacts/cfo-reporting/app/companies.css`: gives the expanded action column
  bounded sizing and switches to labeled Company cards at narrow content widths.
- `artifacts/cfo-reporting/components/reporting-company-selector.tsx` and `.css`:
  add one/multiple/all-company selection to the Reporting overview. Each selected
  Company has independent Management P&L and Account Mapping links.
- `artifacts/cfo-reporting/components/workspace-overview.tsx`: embeds the selector.
- `artifacts/cfo-reporting/lib/reporting-company-selection.ts`: parses, filters,
  deduplicates and serializes URL selections against the server-authorized list.
- `artifacts/cfo-reporting/lib/reporting-company-selection.test.ts` and
  `lib/qbo/persistence.test.ts`: selection and multi-company regression coverage.

## Reporting selection

Open **Reporting → Reporting overview → Report companies**.

- **One company:** choose one from the dropdown.
- **Multiple companies:** use individual checkboxes, including zero selections.
- **All companies:** includes only Companies in the current authorized firm.
- The URL stores the selection: repeated `company=ID` parameters, or
  `companies=all`. `companies=none` represents an explicitly empty selection.
  `selectionMode=multiple` preserves the checkbox view with zero or one choice.
- Reload and returning from a report preserve the URL selection. Invalid or
  foreign IDs are excluded; a mixed all/explicit request fails closed to empty.
- This report-launcher selection does not change the single-company sidebar or
  any mapping mutation target. Report services independently reauthorize access.
- **No consolidation, aggregation, financial sync, or calculations are added.**

## Migrations

No schema changes are needed. **No migration SQL is proposed or executed.**
Existing tables, connections, mappings, snapshots, and token encryption remain.
No production credentials, production data, or publishing settings are changed.

## Tests

Commands run from the workspace root:

```sh
pnpm --filter @workspace/cfo-reporting exec tsx --test \
  lib/reporting-company-selection.test.ts lib/workspace-navigation.test.ts
pnpm --filter @workspace/cfo-reporting run typecheck
pnpm --filter @workspace/cfo-reporting run build

artifacts/api-server/node_modules/.bin/esbuild \
  artifacts/cfo-reporting/lib/qbo/persistence.test.ts \
  --bundle --platform=node --format=cjs --conditions=react-server \
  --outfile=artifacts/cfo-reporting/.local/qbo-multicompany-test.cjs
node --conditions=react-server \
  artifacts/cfo-reporting/.local/qbo-multicompany-test.cjs

artifacts/api-server/node_modules/.bin/esbuild \
  artifacts/cfo-reporting/lib/financial/financial.test.ts \
  --bundle --platform=node --format=cjs --conditions=react-server \
  --outfile=artifacts/cfo-reporting/.local/financial-test.cjs
node --conditions=react-server \
  artifacts/cfo-reporting/.local/financial-test.cjs
```

All six selection/navigation unit tests, typecheck, production build, QBO
persistence regression, and financial regression passed.

The QBO regression uses isolated synthetic development fixtures and mocked
provider responses. It verifies separate realms and integrations in one firm,
independent reconnection without changing the first Company’s connection,
cross-firm denial, duplicate rejection before token acquisition, encryption
binding, refresh/reconnect locking, safe metadata, and account-sync timestamps.
Read-only Company checks use unexpired synthetic credentials and assert zero
provider calls. The financial regression checks snapshot failure preservation,
exact calculations, account mappings and role/Company/organization isolation.
Synthetic fixtures are removed by the tests.

Signed-in browser verification passed for one/multiple/all selection, zero/one
selection in checkbox mode, URL/reload/back persistence, independent sidebar
selection, foreign/mixed query rejection, existing P&L navigation, OWNER action
form contracts, MEMBER read-only access, and 402px Reporting usability.
The foreign Company report rendered the not-found page; that browser navigation
timed out before its HTTP status could be captured. The independent server
isolation regressions passed.

The initial OWNER Companies layout was crowded after adding actions. After the
scoped layout correction, a focused visual check passed at 1440px and 402px,
including a long Company name and all four actions. No horizontal page overflow
or column overlap was observed. All exact browser test fixtures and temporary
Clerk development identities were cleaned and audited; pre-existing records
were retained. Browser checks did not submit QBO actions or contact QuickBooks.

## Test a second QuickBooks sandbox Company

1. Use the **development preview**, signing in as an OWNER or ADMIN of the
   existing firm. Use Intuit Development settings and the configured
   development callback, not the published-app callback.
2. Open **Accounting → Companies**. Note the first Company's name and status.
3. Choose **Connect new company**. Do **not** use the first Company's Reconnect
   button to attach a different realm.
4. In Intuit, authorize a **different sandbox Company/realm**.
5. After callback, confirm both Companies appear separately. The first Company's
   existing Integration, credentials, mappings and snapshots must be retained.
6. Use **View Reports** on each Company. Existing saved reports remain separate;
   a new Company without a snapshot must show Not fetched, not invented zeros.
7. On **Reporting overview**, choose One, Multiple, then All Companies. Confirm
   each link opens the intended Company, including after reload and back.
8. If desired, explicitly choose **Sync accounts** for the new Company. This
   invokes only the existing Chart of Accounts sync, not a new financial sync.
9. To test reconnection, reconnect that same Company to its same sandbox realm.
   It should reuse the same Company/Integration, not create a duplicate.

These manual external authorization steps were **not performed automatically**.

## Outstanding risks and limitations

- Actual authorization of a second Intuit sandbox Company still needs the
  interactive manual check above; mocked regression tests cannot replace it.
- Global realm uniqueness is stricter than organization-local uniqueness.
  Cross-firm reuse/transfer would need a separate policy decision and migration
  approval; it is not part of this change.
- Clerk-native Organizations and firm switching are not introduced. The existing
  Clerk identity + database membership authorization model is retained.
- Existing Company status loading may refresh expired development credentials,
  using the unchanged locking mechanism. It is not guaranteed to be a purely
  read-only provider operation. Integrity audits do not invoke that path.
- Multi-company selection opens individual reports only. Consolidation,
  intercompany eliminations, currency normalization and combined periods remain
  explicitly out of scope.
