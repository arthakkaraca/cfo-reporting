# CFO Reporting

A Company-centered CFO workspace with provider-neutral integration identities, a secure QuickBooks Online sandbox connection, Chart of Accounts sync, statement-aware mappings, and source-reconciled Management P&L actuals.

## Run & Operate

- `pnpm --filter @workspace/cfo-reporting run dev` — run the Next.js dashboard
- `pnpm --filter @workspace/cfo-reporting run typecheck` — typecheck the dashboard
- `pnpm --filter @workspace/cfo-reporting run build` — build the Next.js server application
- `pnpm --filter @workspace/cfo-reporting run start` — run the production server

## Application navigation

Signed-in visitors enter `/workspaces`, with clickable Accounting, Reporting, and Analytics cards. Each workspace has an overview at `/workspaces/[workspace]` and a contextual forest-green sidebar. Accounting links to Companies and Chart of Accounts; Reporting links to Management P&L and Reporting Setup / Account Mapping. Analytics, Balance Sheet reports, Cash Flow, Budget and Variance, KPIs, trends, forecasting, and scenario analysis are labeled Coming Soon, without nonfunctional feature links or new calculations. The brand and Switch workspace links return to the main workspace landing.

The selected Company is retained in browser storage scoped to both user and firm, and validated against the server-supplied authorized company list. Company URLs take precedence over stored selection; invalid/foreign URLs are not redirected to a different company. Selection is navigation metadata, never an authorization source. Switching companies retains the current feature and its valid report month or statement query. All existing URLs, including `/dashboard`, remain available. Company details retain existing QBO connection and OWNER/ADMIN sync controls.

`/accounts` and `/reporting` are Company pickers. Company-specific `/companies/[companyId]/accounts` and `/companies/[companyId]/reporting` reuse the same accounting/mapping UI and services; there is no separate synchronization or mapping engine.

Reporting overview also has a separate one/multiple/all-Company report launcher. Its URL selection is filtered against the firm-authorized Company list; invalid IDs never authorize access. It opens individual Company reports only, does not change the sidebar Company or mapping targets, and performs no consolidation. Companies exposes the existing account sync and View Reports actions, with last successful account sync shown separately from financial/transaction sync. See `docs/multi-company-phase-1.md` for architecture, validation, second-sandbox instructions, and limitations.

Workspace changes do not update the published release automatically. Republish after validation. For a legacy published prototype without a production database, provision the persistent database through publishing and sign in/reconnect QuickBooks as needed; never assume an old prototype session migrated. Verify the live signed-in path Dashboard → Companies → Company → Chart of Accounts → Sync → Account Mapping after publishing, not only the development preview. Production data checks remain read-only.

## Stack

- pnpm workspaces, Node.js 24, TypeScript
- Web app: Next.js App Router with React
- Build output: Next.js server build with App Router API routes

## Where things live

- `artifacts/cfo-reporting/app/` — Next.js pages, layout, and global styles
- `artifacts/cfo-reporting/next.config.ts` — Next.js server and path configuration
- `artifacts/cfo-reporting/app/api/qbo/` — server-side QuickBooks OAuth and status routes
- `artifacts/cfo-reporting/lib/qbo/` — OAuth client and connection-store boundary
- `artifacts/cfo-reporting/package.json` — app commands and dependencies

## Architecture decisions

- OAuth credentials are read only by server routes. The client secret and tokens must never be returned to or logged by browser code.
- QuickBooks OAuth uses Intuit's authorization-code flow, validates state, and calls the sandbox API for company information.
- Clerk verifies server sessions; PostgreSQL owns users, organizations, and OWNER/ADMIN/MEMBER memberships. Empty-database bootstrap is disabled unless the server-only `CFO_FIRST_OWNER_CLERK_USER_ID` explicitly designates the authenticated Clerk user. Existing firms never auto-enroll later accounts. No invitation or role-management UI is included.
- All company access derives from the server session's membership. Owners/admins manage QBO connections; members can view safe connection details.
- Company is the central business entity. Companies own multiple Integration instances with provider types QUICKBOOKS_ONLINE, SHOPIFY, AMAZON_SP_API, STRIPE, and OTHER; multiple instances of the same provider are permitted. Only QBO is connected today.
- QBOConnection is a required, company/provider-scoped specialization of Integration. Preserve the current one-QBO-accounting-ledger-per-company policy, realm uniqueness, Company-bound token encryption, and reconnect/refresh lock order.
- QBO connections persist in PostgreSQL. Access/refresh tokens use application-layer AES-256-GCM encryption with company-bound associated data. Realm IDs and encrypted or plaintext tokens are never included in browser responses.
- OAuth state is single-use, expires after ten minutes, and is bound to the authenticated user, firm, and optional target company. Connect requests use same-origin POST forms.
- Expiring tokens refresh server-side when the Companies page/status route loads. Database locks cover provider calls and atomic token rotation, including concurrent reconnects. Provider outages preserve saved credentials and show a warning; expired/revoked refresh tokens require reconnection.
- Development schema changes use the database package's push command; managed production schema changes are applied by Replit's Publish flow, not application startup.
- Chart of Accounts synchronization, editable management-reporting hierarchy, and Company-specific account mappings are implemented. Transaction synchronization, journal posting, other-provider integrations, budgets, financial statements, and Management P&L calculations remain out of scope; do not add fictional financial figures.
- Future ingestion, AccountingRule and reconciliation designs are in `docs/data-architecture.md`. Do not create unused commerce/rule tables or implement Shopify/Amazon/Stripe, journal posting or financial reports until explicitly requested.

## Product

The public homepage explains the app and offers sign-in/sign-up. The protected Companies page shows company names, connection status/date, and last successful financial sync (not yet implemented). Each Company links to its Chart of Accounts, with search/type/mapping filters, account hierarchy/status, sync tracking, individual/bulk mapping/unmapping, and editable shared Management P&L sections/detail lines. OWNER/ADMIN can sync and edit; MEMBER reads only. The initial firm has disconnected Brava, PSI, and Client C records. Financial transaction synchronization and reports are intentionally not implemented.

## Accounting sync and reporting boundaries

- Sync queries the sandbox Account API with minor version 75, includes `Active IN (true, false)`, and uses `ORDERBY Id STARTPOSITION … MAXRESULTS 1000` until a short/empty page. There is no scheduled or incremental sync yet; persistent source IDs, SyncTokens, timestamps, and stable UUID upserts are the incremental foundation.
- All provider pages and hierarchy are validated before applying an atomic snapshot. Provider paging is not a point-in-time snapshot: source edits during pagination can still require another sync. Duplicate IDs/cycles, malformed responses, partial failures, limits, and rate limits fail without replacing existing accounts/mappings.
- Per-Company advisory sync locks reject overlapping syncs. Token refresh/reconnect still use existing realm/row locks; a rejected access token permits one forced refresh and one API retry.
- Inactive accounts retain their source `active` flag. Absent accounts retain their last source data and mappings, with `sourcePresent=false` and `missingSince`; source-change events preserve snapshots. No accounting accounts are hard-deleted by sync. Deactivation counts cover newly inactive and newly missing active records.
- Optional provider balances are lexical JSON decimals stored as PostgreSQL `numeric(24,8)`; out-of-range values fail rather than round. Node.js 24 JSON reviver source context avoids a floating-point conversion. No source balances or calculated totals are presented as Management P&L results.
- Default Management P&L definitions are reusable within the organization; edits are shared, while each Company's mappings remain separate. Only DETAIL lines receive accounts; SUBTOTAL/CALCULATED lines cannot accept account mappings. The separate financial service calculates supported P&L lines without editing these definitions. Parent links must remain in the same template/section and be acyclic. There is no name-based mapping or suggestion engine.
- Safe API responses never include realm IDs, OAuth credentials, raw upstream errors, database errors, or stacks. All writes recheck OWNER/ADMIN and Company ownership; JSON write endpoints additionally check request origin.
- Development schema updates use `pnpm --filter @workspace/db run push`.

Reporting templates carry `PROFIT_AND_LOSS` or `BALANCE_SHEET`. Each Company has a separate assignment per statement type. P&L uses the original assignment and mapping tables; Balance Sheet uses additive separate tables with equivalent Company/organization, Template/organization, account/Company, and line/template foreign keys. The default Management P&L is expanded in place once, preserving existing line IDs, mappings, custom names, and account records. A separate editable Balance Sheet hierarchy is available; Balance Sheet actuals/calculations remain out of scope.

Statement type is stored only on `report_templates` and checked against the selected storage table by the reporting service. Preserve the production `company_report_templates` Company-only primary key, existing Company + Template unique constraint, and the original `account_mappings` Company + account primary key and foreign keys. Each statement's assignment table enforces one row per Company. The organization advisory lock serializes provisioning/edits; custom assignments are retained and wrong-statement assignments fail without mutation. No existing assignments or mappings need copying or moving.

Migration safety: the user does not accept avoidable removal/replacement of existing production primary keys, even temporarily during a failed migration. Prefer additive changes and preserve existing constraints throughout. Never add production migration scripts, startup/build DDL, or bypass normal Publish validation. Before recommending Publish, test the proposed SQL in generated order on an isolated exact production-schema/data clone, including interrupted/rollback behavior; synthetic accounts alone are not that proof.

The mapping screen defaults to accounts relevant to its selected statement and offers P&L Accounts, Balance Sheet Accounts, and All Accounts. Its Unmapped count/filter only applies to eligible accounts for that statement. New mappings are validated server-side for statement applicability, and subtotal/calculated lines cannot accept mappings. No accounts are assigned automatically.

Statement-reporting regressions (development only):
```sh
artifacts/api-server/node_modules/.bin/esbuild artifacts/cfo-reporting/lib/accounting/statement-reporting.test.ts --bundle --platform=node --format=cjs --conditions=react-server --outfile=artifacts/cfo-reporting/.local/statement-reporting-test.cjs
node --conditions=react-server artifacts/cfo-reporting/.local/statement-reporting-test.cjs
```

Reporting Publish-diff regression (schema generation only; never applies production DDL):
```sh
node lib/db/reporting-migration.test.cjs
```

`lib/db/reporting-rehearsal.test.cjs` builds a development-only transactional clone rehearsal from read-only production catalogs. Supply a consistent production-data snapshot as opaque text in isolated test-owned staging, bound in small chunks; never parse its numeric values through JavaScript or write private data to files. The rehearsal checks full original-row fingerprints, original constraint/index OIDs and definitions after each statement, valid constraints/primary keys, and injected rollback at every migration prefix. The clone is rolled back; always dispose staging in `finally`. This is a test, not a deployment migration.

Development accounting regression (synthetic fixtures, mocked QBO responses, cleanup):

```sh
artifacts/api-server/node_modules/.bin/esbuild artifacts/cfo-reporting/lib/accounting/accounting.test.ts --bundle --platform=node --format=cjs --conditions=react-server --outfile=artifacts/cfo-reporting/.local/accounting-test.cjs
node --conditions=react-server artifacts/cfo-reporting/.local/accounting-test.cjs
```

## Financial actuals — Phase 1

The user considers QBO account synchronization and statement-aware mapping production-tested. Do not change that engine, OAuth architecture, mappings, isolation rules, or production data when adding financial actuals.

`/management-pl` is a Company picker; `/companies/[companyId]/management-pl?month=YYYY-MM` displays saved current-month, prior-month, prior-year-same-month, and fiscal-YTD actuals. OWNER/ADMIN can explicitly refresh; MEMBER can only read saved reports. Opening either reporting page makes no QBO calls. The default is the last completed UTC month. No snapshot means “Not fetched”, never an implied zero.

Architecture decision: append-only, structured source snapshots, not on-demand page fetching or normalized account-period balances. **Why:** reports stay auditable and readable without provider calls; failed or incomplete refreshes cannot replace usable financial data. Each snapshot retains all four reports' exact account-ID amounts, native source totals, dates, basis, currency, and source-generated times. Classification uses current mappings, not frozen mapping copies. A different reconnected realm cannot reuse a previous realm's snapshots. Future transaction drill-down will require separate transaction ingestion; these report snapshots are not transactions.

Only server-side GETs to the QBO sandbox Preferences and ProfitAndLoss endpoints retrieve data, using existing encrypted credentials/token locks. Account-ID matching is Company + Integration scoped. Missing/unreliable IDs or unsupported report shapes stop refresh and preserve old snapshots; do not introduce name matching without stopping and documenting the limitation first.

The diagnostic table precedes management presentation. Mapped DETAIL P&L accounts alone contribute to management calculations. Unmapped, unsynchronized, and incompatible legacy mappings stay visible and contribute to independent reconciliation. Parent-account own activity is native parent summary minus descendants, avoiding double counting. Exact eight-decimal integer arithmetic is used; percentage division is explicitly rounded to two decimals. Reconciliation compares each period's all-source signed account total with that same period's native Net Income; only exactly zero is Reconciled.

Keep transaction sync/drill-down, budgets, Balance Sheet actuals, cash flow, forecasts, scheduled refresh, journals, and Shopify/Amazon/Stripe out of this milestone. Never write QBO data or publish automatically.

See `docs/financial-actuals-phase-1.md` for endpoints, architecture alternatives, source/parser limits, calculation semantics, tests, and the additive migration proposal. No production DDL or financial refresh has been performed by implementation tests.

Financial regression and schema-only migration inspection:
```sh
artifacts/api-server/node_modules/.bin/esbuild artifacts/cfo-reporting/lib/financial/financial.test.ts --bundle --platform=node --format=cjs --conditions=react-server --outfile=artifacts/cfo-reporting/.local/financial-test.cjs
node --conditions=react-server artifacts/cfo-reporting/.local/financial-test.cjs
node lib/db/financial-migration.test.cjs
```

## Report Packs → Google Sheets (Phase 1 reporting)

Reporting → **Report Packs** (`/report-packs`, `/companies/[companyId]/report-packs`). An OWNER/ADMIN picks a month and basis (company default, Accrual or Cash) and clicks Generate. The server pulls live from QBO and writes one formatted Google Sheet into Google Drive under `CFO Reporting / <Company>`. MEMBER can open past packs only.

Tabs: Summary (KPIs), Management P&L (uses the company's Reporting Setup mapping; omitted with a warning if no template), P&L by Month (fiscal YTD), Balance Sheet (prior vs current month-end with change), Cash Flow by Month (fiscal YTD), AR Aging, AP Aging, Notes (reconciliation of QBO net income vs mapped, unmapped accounts with activity).

Code: `lib/report-packs/` — `qbo-table.ts` (generic QBO report flattener), `kpis.ts`, `layout.ts` (tabs/cells, pure), `google.ts` (OAuth, Drive, Sheets over HTTPS), `store.ts` (tables), `service.ts` (orchestration). Routes: `/api/companies/[companyId]/report-packs` (GET view, POST generate), `/api/google/connect|callback|disconnect`.

Tables `report_google_connections`, `report_company_folders`, `report_pack_runs` are additive and created on first use (`CREATE TABLE IF NOT EXISTS`); the same SQL is in `lib/db/migrations/report-packs.sql`. No existing table changes.

Google uses one Drive connection per firm with the `drive.file` scope (the app only sees files it created). The refresh token is encrypted with `QBO_TOKEN_ENCRYPTION_KEY` (AAD `google:<organizationId>`).

Regression (pure, no network):
```sh
artifacts/api-server/node_modules/.bin/esbuild artifacts/cfo-reporting/lib/report-packs/report-packs.test.ts --bundle --platform=node --format=cjs --outfile=artifacts/cfo-reporting/.local/report-packs-test.cjs
node artifacts/cfo-reporting/.local/report-packs-test.cjs
```

### Required secrets
- `QBO_ENVIRONMENT=production` to use real client books (default is sandbox). Use the Intuit app's **Production** keys for `QBO_CLIENT_ID` / `QBO_CLIENT_SECRET`, register the production redirect URI, and reconnect each company.
- `QBO_CLIENT_SECRET` lives in Replit Secrets only — never in `.replit`.
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` (`https://<app-domain>/api/google/callback`) from a Google Cloud OAuth client (Web application) with the Drive API and Sheets API enabled.

## Client dashboard (Phase 2)

Firm side, on each company's Report Packs page: every successful run saves a frozen dashboard snapshot (KPIs, trailing 12-month trend, report tabs, excluding the internal Notes and KPI Summary tabs). **Publish…** puts that run on the client dashboard for its month, with an optional note; publishing another run for the same month replaces it; **Unpublish** removes it. **Client dashboard access** invites people by email (Clerk invitation email; redirect to /sign-up) and removes access.

Client side, `/portal` and `/portal/[companyId]?month=YYYY-MM`: KPI tiles, the firm's note, trend charts, Budget vs Actual (when present), report tabs with CSV download and print. Clients only ever see published months; no QuickBooks calls happen on client page loads. Sign-in and sign-up land on `/home`, which sends firm members to `/workspaces` and clients to their dashboard.

Isolation: clients are never organization members, so every firm page and API (which require membership) stays closed to them. A client's companies come from `client_access` rows matching one of their **verified** Clerk emails; the first account to claim an invitation is bound to it (`clerk_user_id`), so another account with the same unverified/added email cannot reuse it. Firm members can preview any of their firm's company dashboards.

Tables (additive, created on first use, same SQL as `lib/report-packs/store.ts`): `report_pack_snapshots`, `dashboard_publications`, `client_access`.

Branding: the firm name comes from the organization. To show a logo, add `artifacts/cfo-reporting/public/brand/logo.svg` (or `logo.png` / `logo.jpg`).

## FP&A (Phase 3)

Reporting → **FP&A** (`/fpa`, `/companies/[companyId]/fpa?year=YYYY`). One plan per company per fiscal year (fiscal start from QBO preferences).
- **Create plan**: pulls this and last fiscal year's monthly P&L by account and the last closed month's balance sheet; seeds the budget from last year's actuals × revenue/cost growth %.
- **Refresh actuals**: re-pulls QBO (throttled reader shared with report packs). Pages read the saved snapshot; no QBO calls on page load.
- **Budget vs actual**: YTD and by month, favorable/unfavorable by line type; unbudgeted accounts still appear.
- **Forecast** (account level): rolling 12 months after the last closed month; each account starts from its own last-3-month run-rate. Revenue accounts grow at the revenue rate, cost-of-goods accounts follow revenue (or are scaled to a target gross margin), expense accounts grow at the expense rate, other income/expense stay flat; any account can override with its own growth % or a fixed monthly amount; hires are a separate expense line. Forecast period: any range up to 36 months after the last closed month (e.g. Jan–Dec next year), saved per plan (`forecast_from`/`forecast_to`); months between the last closed month and the start are projected so opening balances carry forward. Each month has a projected cash flow (indirect): opening cash, net income, change in AR/AP, cash from operations, investing, financing, other one-offs (cash items are tagged), net change, closing cash; runway counts from the first open month. Drivers per scenario (base/upside/downside): monthly revenue growth, gross margin, expense growth, new hires, one-off cash items, DSO/DPO. Cash = prior cash + net income − ΔAR + ΔAP + one-offs; runway = full months before cash goes negative.
- **Excel budget**: Edit budget → Download Excel template (every account × fiscal month, pre-filled) and Import from Excel (replaces the year's budget; rows matched by Account ID, then name; rows without ID become budget-only lines). `lib/fpa/excel.ts` (exceljs), routes `/api/companies/[companyId]/fpa/template` and `/fpa/import`; test `lib/fpa/excel.test.ts` (bundle with `--conditions=react-server --external:exceljs`).
- **Export to Google Sheet** (same company folder; updated in place) with optional view-only sharing to the company's invited client emails.
- **Publish**: a client-facing summary (budget vs actual + scenario results, no detailed assumptions) appears on the client dashboard; one published plan per company.
Code: `lib/fpa/engine.ts` (pure), `lib/fpa/output.ts` (model, Sheet tabs, client payload), `lib/fpa/store.ts`, `lib/fpa/service.ts`; tests `lib/fpa/engine.test.ts`, `lib/fpa/output.test.ts` (bundle with esbuild and run with node, like the report-pack test). Tables `fpa_plans`, `fpa_publications` are additive and created on first use.

### Driver-based budget (FP&A)
- Budget lines (`fpa_plans.budget` jsonb, no schema change) can carry rules, resolved by `lib/fpa/drivers.ts` (`resolveBudget`); `amounts` always holds the resolved months. Precedence: `driver` → `details` → `spread` → typed amounts.
  - `driver`: % of another account or of a total (revenue, COGS, gross profit, opex), with a month lag (lagged months at the start of the year use last year's actuals). A line can't use a total that includes its own category; cycles are reported.
  - `details`: vendor lines (seeded from last fiscal year's General Ledger for that account via `vendorSeed`, parsed by `lib/fpa/ledger.ts`), units × rate, payroll by person or title (headcount, salary, start/end month, raise % and month, employer taxes & benefits %), free-form lines.
  - `spread`: annual amount spread like the last 12 closed months (by calendar month), by manual monthly %, or evenly.
- Budget dependency rules also drive every forecast scenario (as `ratio` account overrides marked "budget rule") unless a scenario sets its own rule for that account. Scenarios can also add ratio rules per account and revenue seasonality (none / last 12 months / manual % per calendar month).
- Saving or refreshing actuals re-resolves rule lines. Excel import keeps rules on calculated lines and ignores the file's amounts for them. Test: `lib/fpa/drivers.test.ts`.

## Bookkeeping: bank & cards (Accounting workspace)

`/bookkeeping`, `/companies/[companyId]/bookkeeping`, API `/api/companies/[companyId]/bookkeeping` (GET view; POST actions, OWNER/ADMIN).
- Source: QuickBooks' public API can't read the bank feed's "For review" queue, so each client gets a catch-all bank rule (money out → Uncategorized Expense, money in → Uncategorized Income, auto-confirm). "Check QuickBooks" (`scan`) reads Purchases and Deposits on Bank / Credit Card accounts whose line sits in an uncategorized account (`lib/books/bank.ts`, accounts set in Settings; default: names matching uncategorized / ask my accountant / suspense).
- Suggestions, in order: firm rules (`books_rules`), transfers (equal opposite amounts across two own accounts within 5 days → both sides to the "Transfers in transit" clearing account; one-sided card/loan payments to the named account), exact-amount matches to one open invoice (deposit) or bill (payment), the client's own last-12-months history (payee / normalized description → account, with confidence), then AI (`lib/books/ai.ts`, Anthropic Messages API, `ANTHROPIC_API_KEY`, model `BOOKS_AI_MODEL` default `claude-haiku-5-5`; only date, amount, description, payee and the chart of accounts are sent; each line is sent once).
- Nothing posts without approval. Posting (`lib/books/execute.ts`): categorize/transfer = update that line's account (+class, +vendor if none); invoice match = create a Payment for the invoice, then link it into the deposit; bill match = create a BillPayment from that bank/card, then delete the feed's uncategorized expense. Closed periods (QBO book close date) are refused. Writes use QBO `requestid` for idempotency; a failure part-way removes what the action created. Every action stores what it replaced (`books_actions`) and can be undone (refused if QuickBooks shows the line was changed since).
- Firm library and client setup (`lib/books/categories.ts`): firm-wide standard categories (`books_categories`, ~40 seeded once per firm, each under a reporting line) and firm rules (`books_firm_rules`, starter vendor list; longest "contains" match wins) are shared by all clients. Each client maps categories to its own accounts (`books_category_map`), proposed from how the client coded the firm-rule vendors in the last year, then account names/synonyms, then AI; a proposal never overwrites a confirmed mapping. Suggestion order: client rules, transfers, invoice/bill matches, firm rules (0.85 confirmed / 0.7 unconfirmed) vs. client history (history wins only at ≥0.9), then AI. The accuracy test replays the last 90 days of already-categorized lines using only what was known before them (no AI) and stores the result in `books_settings.accuracy`. Setup tab: read QuickBooks → map categories → accuracy test → go live (`setup_completed_at`).
- Client sources & rules (`lib/books/sources.ts`, `books_settings.config` / `profile` jsonb): Setup asks first where each account's transactions come from (bank feed, Expensify, Rippling, Gusto, ADP, Bill.com, Ramp, Brex, A2X, FlowFI…), then checks that against 12 months of QuickBooks (source fingerprints in memos, line text and doc numbers; `profile`). Per client: class required (placeholder "Uncategorized" classes don't count), a default class per bank/card account, accounts an integration books (only duplicates are suggested there: a feed copy of an Expensify/Bill.com line within 7 days, including copies already posted, item keys prefixed `dup:`), and own-account payments either through a clearing account or "per side": each bank line books to its own class, using a pair per (paying class, receiving class) that names what the payer and the receiver book to (a due-to/due-from pair settles an accrual and is checked against its open balance; expense/income accounts book a fee share to the P&L). A line whose other side isn't in the scan is matched from the account number in its memo (…7981 / 7XXXX7981) at 0.75. Duplicates are removed by deleting the feed copy (undo recreates it). Matching: every feed line is checked against entries already booked on that bank/card within 7 days, same amount and direction (integrations 0.85, FlowFI, or entered by hand 0.75; customer payments, bill payments, card payments and journal entries netted per account), never against Transfers; a match removes the feed copy. Entries an integration created (Expensify, Rippling, Bill.com, FlowFI…, see `finalSource`) are final: they never enter the review queue, and posting refuses to recode, match or delete one even if asked.
- Deferred fee schedules (`config.deferrals`, `books_settings.recognition` jsonb): a receipt whose bank text contains a schedule's words goes to its deferred account and class; the Fee schedules tab compares each receipt booked to that deferred account with the month-end recognition it needs (amount / months from the receipt's month, last month takes the rounding) against journal entries already moving deferred → income in that month (FlowFI's or anyone's), and posts only the selected missing months as journal entries (doc `CFO-YYYYMM-<receipt>`; undo deletes the entry; closed periods refused).
- Tables (created on first use): `books_settings`, `books_items`, `books_actions`, `books_rules`, `books_categories`, `books_firm_rules`, `books_category_map`. Tests: `lib/books/bank.test.ts`, `lib/books/categories.test.ts`, `lib/books/execute.test.ts` (in-memory QuickBooks with sync tokens and request ids).

## Executive analytics (firm-only)

Reporting → **Executive analytics** (`/analytics`, `/companies/[companyId]/analytics`). One client deep-dive per company, firm staff only (clients never see it).
- Data: `lib/analytics/service.ts` pulls 24 closed months from QBO (P&L by month, Balance Sheet by month, AR aging, Sales by Customer/Product, Expenses by Vendor — the last three optional) into `analytics_snapshots` (JSON). `lib/analytics/engine.ts` is pure: monthly metrics (margins, YoY, TTM, cash, current/quick ratio, DSO/DPO/DIO/CCC, debt-to-equity), revenue/expense drill-down, expense spikes, benchmark comparison and the weighted health score (profitability 25, growth 20, liquidity 20, cash runway 20, collections 15) with alerts.
- Refresh: on demand (button), automatically when the page opens on data older than 20 hours, and nightly via `POST /api/cron/analytics` with `Authorization: Bearer $ANALYTICS_CRON_SECRET` (secret ≥ 24 chars; acts as each organization's owner; one refresh per company at a time).
- Benchmarks: firm-entered peer sets (`analytics_benchmark_sets`, quartiles per metric, with source) assigned per company (`analytics_company_settings`). No benchmark figures are built in.
- PDF report: tab "PDF report" → `POST /api/companies/[id]/analytics/pdf` (any firm member; no QBO call) builds a branded PDF with `pdf-lib` (`lib/analytics/pdf.ts`): executive summary, health, key figures, month + fiscal-YTD P&L vs prior year with the results narrative, chosen alerts, trends, ratios, drill-downs. Benchmarks are not included. The narrative is drafted by `lib/analytics/narrative.ts` (revenue, COGS, opex, net operating income, other income/expenses, net income with a YTD bridge) and edited in the browser; drafts are kept in the browser's localStorage per company and month. Logo from `public/brand/logo.png|jpg`, firm name from the organization.
- Tables are created on first use (`CREATE TABLE IF NOT EXISTS`, advisory lock). Tests: `lib/analytics/{engine,narrative,pdf}.test.ts`.

## Runtime configuration

- `ANTHROPIC_API_KEY` (secret, optional): AI suggestions in Bookkeeping. Optional `BOOKS_AI_MODEL` overrides the model.
- `ANALYTICS_CRON_SECRET` (secret, optional): enables the nightly analytics refresh endpoint.

The app must run as a Node.js Next.js server in production; static export cannot serve the OAuth callback or status routes. Configure `QBO_CLIENT_ID`, `QBO_CLIENT_SECRET`, and `QBO_REDIRECT_URI` in the environment, with the redirect URI registered at Intuit matching `/api/qbo/callback`.

The development `dev` command requires a development-only `QBO_DEV_REDIRECT_URI` and supplies it as `QBO_REDIRECT_URI` only to the Next.js development process. Register that exact preview callback in the Intuit app's Development settings before sandbox authorization. **Why:** a shared published-app callback would return development authorization to the published app instead of the development database. Do not change the shared callback, production settings, credentials, or OAuth implementation to connect the development sandbox. The production `build` and `start` commands do not use this override.

`QBO_TOKEN_ENCRYPTION_KEY` must be a securely generated 64-character hexadecimal secret (32 bytes). Connections fail closed until it is configured. Keep the key stable and backed up securely; replacing it without re-encrypting existing records makes their tokens unreadable. Prior in-memory connections are not migrated and must be authorized again.

Managed Clerk provisions its own keys. Next uses server-side `CLERK_PUBLISHABLE_KEY` and managed `CLERK_PROXY_URL`; the production Frontend API proxy remains on the shared Express server at `/api/__clerk`, mounted before body parsing.

## QBO regression checks

Run only against development, never production. The test uses random synthetic database fixtures, a process-local encryption key, and a mocked Intuit endpoint; it removes its fixtures afterward:

```sh
artifacts/api-server/node_modules/.bin/esbuild artifacts/cfo-reporting/lib/qbo/persistence.test.ts --bundle --platform=node --format=cjs --conditions=react-server --outfile=artifacts/cfo-reporting/.local/persistence-test.cjs
node --conditions=react-server artifacts/cfo-reporting/.local/persistence-test.cjs
```

To verify against the already configured private key without displaying or replacing it, prefix the test command with `CFO_TEST_USE_CONFIGURED_KEY=1`. Provider responses still use mocks and all database fixtures remain synthetic.

Company/integration isolation and database-constraint regression:

```sh
artifacts/api-server/node_modules/.bin/esbuild artifacts/cfo-reporting/lib/integration-isolation.test.ts --bundle --platform=node --format=cjs --conditions=react-server --outfile=artifacts/cfo-reporting/.local/integration-isolation-test.cjs
node --conditions=react-server artifacts/cfo-reporting/.local/integration-isolation-test.cjs
```

The legacy backfill test is specific to the nullable additive migration stage,
before enforcing `integration_id NOT NULL`; do not run it on the final schema.
No development test or backfill script runs in production or at startup.

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
