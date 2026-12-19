# Live QuickBooks sandbox P&L verification

## Result: production-readiness gate failed

Checked on **2026-10-03 UTC** using the owner's authorized **development sandbox connection**, existing token store, and read-only QuickBooks requests. No production credentials were copied, production data accessed or written, accounting transactions synchronized, account sync invoked, mappings changed, OAuth implementation changed, or app published.

Two four-period sets were inspected during evidence collection: the default completed month **September 2026**, and a populated sample month **February 2026**. These are native **QBO ProfitAndLoss API** comparisons, not a claim of having inspected the QuickBooks web UI. The reusable verifier now enforces the project's stricter stop policy: the first unsupported response shape or reconciliation failure ends provider requests. The historical evidence below does not authorize continuing after that stop condition.

Live Preferences returned **Accrual**, fiscal-year start **January**. Every request used identical returned/requested dates and basis, `summarize_column_by=Total`, and `minorversion=75` against `sandbox-quickbooks.api.intuit.com`. All reports returned **USD**. Final native generated timestamps were 2026-10-02 21:17:56–21:17:58, UTC−07:00.

## Native totals and exact comparisons

Amounts are USD decimal strings; populated comparisons use independent eight-decimal integer arithmetic, not floating-point tolerances.

| Selected month | Period | Inclusive dates | Native QBO net income | Independently extracted net income | Exact difference | Parser |
|---|---|---|---:|---:|---:|---|
| 2026-02 | Current | 2026-02-01–2026-02-28 | -34 | -34 | 0 | Accepted |
| 2026-02 | Prior month | 2026-01-01–2026-01-31 | -644.71 | -644.71 | 0 | Accepted |
| 2026-02 | Prior-year month | 2025-02-01–2025-02-28 | No monetary cells | Not normalized | Not evaluable | Rejected |
| 2026-02 | Fiscal YTD | 2026-01-01–2026-02-28 | -678.71 | -678.71 | 0 | Accepted |
| 2026-09 | Current | 2026-09-01–2026-09-30 | No monetary cells | Not normalized | Not evaluable | Rejected |
| 2026-09 | Prior month | 2026-08-01–2026-08-31 | No monetary cells | Not normalized | Not evaluable | Rejected |
| 2026-09 | Prior-year month | 2025-09-01–2025-09-30 | 91.25 | 91.25 | 0 | Accepted |
| 2026-09 | Fiscal YTD | 2026-01-01–2026-09-30 | -678.71 | -678.71 | 0 | Accepted |

All available native category subtotals matched recursive extracted activity. Native September YTD and February YTD were identical; no subsequent activity was present in these returned sample reports.

## Account identity and parent rollups

| Populated range | Data rows | Account-parent sections | Parents with nonzero own activity | Extracted unique account IDs |
|---|---:|---:|---:|---:|
| February 2026 | 1 | 0 | 0 | 1 |
| January 2026 | 22 | 8 | 5 | 30 |
| January–February 2026 | 22 | 8 | 5 | 30 |
| September 2025 | 3 | 3 | 1 | 6 |
| January–September 2026 | 22 | 8 | 5 | 30 |

- Every observed activity row supplied a nonempty unique string ID in `ColData[0].id`.
- Every observed account parent supplied a reliable ID in `Header.ColData[0].id`, including parents with blank/zero own activity.
- Organizational category/calculated sections had no account IDs and were not matched to accounts.
- Parent own activity was independently computed as native Summary minus recursively extracted descendants, and compared by ID and amount with the production parser. Explicit nonblank header amounts agreed.
- No missing or ambiguous account IDs were observed. The verification tool preflights identities before arithmetic and stops if any are missing or duplicated. No names are used to resolve identity.

## Unmapped contribution checks

The newly connected sandbox had **zero synchronized local accounts**. No account sync or mappings were manufactured for this task. All extracted live activity therefore remained unsynchronized/unmapped, with mapped contribution exactly zero.

Each accepted live period was independently passed through `aggregateFinancials` with no local accounts or hierarchy. Repeating that period in the calculator input is an isolated aggregation check, **not a valid saved four-period snapshot**.

| Populated range | Nonzero unmapped accounts | Signed unmapped net-income contribution | Absolute raw activity |
|---|---:|---:|---:|
| February 2026 | 1 | -34 | 34 |
| January 2026 | 27 | -644.71 | 9617.31 |
| January–February 2026 | 27 | -678.71 | 9651.31 |
| September 2025 | 4 | 91.25 | 691.25 |
| January–September 2026 | 27 | -678.71 | 9651.31 |

Every signed contribution, nonzero count, and absolute activity agreed with the independent native-row calculation. Expense signs were subtracted, not incorrectly added as revenue. Parent activity was not double counted.

This does **not** validate live mixed mapped/unmapped management presentation, mapping eligibility against a synced sandbox, or a successful complete refresh/UI snapshot. Existing synthetic regressions cover those calculations; a separately approved sandbox setup is needed for live mixed-mapping evidence.

## Blocking live response shape

For the three empty ranges, QuickBooks returned:

```json
{
  "Header": {
    "ReportName": "ProfitAndLoss",
    "ReportBasis": "Accrual",
    "SummarizeColumnsBy": "Total",
    "Currency": "USD",
    "Option": [{ "Name": "NoReportData", "Value": "true" }]
  },
  "Columns": { "Column": [{ "ColType": "Account" }] }
}
```

This is an abbreviated structural excerpt, not a stored raw provider payload. Organizational sections were `Income`, `GrossProfit`, `Expenses`, `NetOperatingIncome`, and `NetIncome`. Their header/summary cells had labels only; there was **no second monetary cell**, no Data activity, and no account-parent activity.

`parseProfitAndLoss` requires two columns (`Account`, `Money`) before it handles `NoReportData`. These genuine one-column responses therefore throw **`unsupported_financial_report`**. The synthetic no-data fixture's two-column shape did not expose this limitation.

Do not report a fabricated zero or a reconciled difference for absent native monetary cells. An explicit, narrowly validated no-data compatibility change is required, along with rejection tests for contradictory no-data activity. No such workaround was implemented here.

Because all four reports must pass before persistence, **neither inspected set can currently become a complete saved snapshot**. The live verification did not call refresh persistence or save partial reports.

## Safety and reproduction

Before/after SQL fingerprints were identical for the sandbox's accounts, P&L mappings, P&L assignment, and financial snapshots. Only Preferences and ProfitAndLoss GETs were issued by the verifier; existing token rotation may run if required. Verification output omits account names, account IDs, realm IDs, credentials, and full upstream bodies.

Run only in development, with an authorized OWNER/ADMIN membership and this task's unsynchronized sandbox:

```sh
artifacts/api-server/node_modules/.bin/esbuild \
  artifacts/cfo-reporting/scripts/verify-qbo-sandbox.ts \
  --bundle --platform=node --format=cjs --conditions=react-server \
  --outfile=artifacts/cfo-reporting/.local/sandbox-verification.cjs

node --conditions=react-server \
  artifacts/cfo-reporting/.local/sandbox-verification.cjs \
  "$SANDBOX_COMPANY_UUID" "$AUTHORIZED_USER_UUID" 2026-02
```

The earlier evidence-collection runs returned **exit 1 / `failed_live_compatibility`**, not a successful readiness result. The approved compatibility fix now accepts the explicit Account-only `NoReportData=true` variant as No activity, retaining absent native Net Income and difference as null. The verifier still stops at the first unsupported shape or failed reconciliation. A fresh complete live run is required before approving production use. The command aborts in production/deployment mode. It does not create test users or reassign memberships.

The sanitized one-column fixture and regression exercise the observed native response, zero source activity, absent native totals, rendered No activity status, and strict populated-report validation without another provider request:

```sh
artifacts/api-server/node_modules/.bin/esbuild \
  artifacts/cfo-reporting/lib/financial/qbo-live-shapes.test.ts \
  --bundle --platform=node --format=cjs --alias:server-only=/dev/null \
  --loader:.css=empty --jsx=automatic \
  --outfile=artifacts/cfo-reporting/.local/qbo-live-shapes-test.cjs
node --test artifacts/cfo-reporting/.local/qbo-live-shapes-test.cjs
```

These regression results are not a substitute for a complete fresh live comparison. The historical evidence above remains unchanged.