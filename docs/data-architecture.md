# Company-owned integration and ingestion architecture

## Status and scope

Company is the business entity. An Organization owns Companies; each Company
owns zero or more Integration instances. A provider account is not a Company,
and a Company exists whether or not it has authorized any provider.

**Implemented in this step:** neutral integration identities, the QBO
specialization's required scoped association, tenant-safe metadata reads,
provider-neutral Company listing, and migration/constraint/regression tests.

**Design only below:** ingestion, normalized commerce entities, AccountingRule,
posting and reconciliation. No commerce tables, accounting-rule tables,
ingestion jobs, new provider clients, journal posting or financial reports have
been implemented. Chart of Accounts synchronization is still a separate step.

## Implemented schema

```text
Organization
  └─ Company
       └─ Integration [many instances; provider and display name]
            └─ Provider-specific connection/credentials
                 └─ QBOConnection [implemented specialization]
```

`integrations` has a generated UUID `id`, required `company_id`, provider enum
(`QUICKBOOKS_ONLINE`, `SHOPIFY`, `AMAZON_SP_API`, `STRIPE`, `OTHER`), display
`name`, and created/updated timestamps. It contains no credentials or arbitrary
configuration blobs. Provider-specific encrypted connection models can be
added when an actual integration is implemented.

There is no unique constraint on `(company_id, provider)`: two Shopify stores,
Stripe accounts or marketplace accounts can coexist under the same Company.
Declaring provider names does not mean those providers work today.

QBOConnection retains its existing Company primary key, globally unique realm,
status, dates and encrypted tokens. It adds required unique `integration_id`
and a provider discriminator fixed to `QUICKBOOKS_ONLINE`. A composite foreign
key to Integration's `(id, company_id, provider)` prevents attaching a QBO
connection to another Company's integration or a non-QBO source. Referenced
integration identity/company/provider changes and deletion are restricted;
there are no cascading credential deletions.

**Current product policy:** one QBO accounting ledger per Company. Generic
Integration is still many-to-one without a provider cardinality restriction.
Adding multiple QBO ledgers later would require explicit ledger selection in
OAuth, refresh and posting paths, not silently choosing the first. Multiple
commerce/payment instances do not require a redesign of Company.

QBO reconnects reuse the same Integration identity. Refreshes change only
provider credential state. Existing realm and parent-company locks still cover
the provider call and atomic persistence of both tokens. Generic metadata has
no duplicate connection-status field: authorization/reconnect status belongs
to the provider connection. A metadata record alone is not proof of connection.

The Company service owns Company listing. QBO enriches the existing UI with a
compatibility status projection, while safe per-Company integration metadata is
available separately. There is no source-management or commerce setup UI.

### Tenant and credential boundary

- Server-verified Clerk identity resolves application Organization membership.
  Client-supplied organization/user IDs never authorize a request.
- Integration access resolves `Integration → Company → Organization` under the
  verified membership, with an optional exact Company check. Cross-tenant
  and wrong-Company access return 404 without leaking source metadata.
- OWNER/ADMIN may manage QBO connections; MEMBER may read safe metadata only.
  Management roles are checked both at the route and storage-service boundary.
- AES-256-GCM envelopes and Company-bound associated data are unchanged, so
  metadata migration does not require token decryption/re-encryption or QBO
  reauthorization. Credentials never enter neutral metadata or browser responses.
- Future rules/source records must have required Company ownership. If a row
  stores `organization_id` for partitioning, enforce a composite FK to the
  Company's Organization instead of trusting independently submitted IDs.
- Every source/destination integration reference must be scoped by a composite
  `(integration_id, company_id)` FK (or the provider-discriminated equivalent).
  Joins, exports, background jobs and reconciliation links must apply the same
  Company/Organization scope. UUIDs alone are not access control.

## Future ingestion layers — not implemented

1. **Provider adapters:** authorized Integration instances fetch only their own
   source account using scoped server credentials. Map provider objects into a
   versioned normalized contract; preserve source semantics and provenance.
2. **Ingestion runs/checkpoints:** Company + Integration + stream + cursor,
   provider request IDs, start/end/status, retry budget and normalization version.
   Cursor advancement and accepted-record persistence must commit together.
3. **Source evidence:** provider object/event IDs, timestamps, payload hash,
   schema/version and optional protected raw-payload storage reference. Minimize
   customer PII; never store credentials in evidence. File bytes belong in
   persistent file storage, not base64 or large file blobs in SQL.
4. **Normalized business records:** source-faithful, Company-owned entities
   described below. Do not turn every record immediately into a journal entry.
5. **Rule evaluation/accounting intent:** immutable versioned rule result with
   references to the original source activity and target ledger integration.
6. **Posting batches and results:** later, approved balanced intents create
   provider-specific postings with stable idempotency keys and recorded remote
   IDs. This layer is deliberately not built now.
7. **Reconciliation:** independently compare source totals, expected settlement,
   actual payout, bank evidence and ledger postings, preserving unmatched items.

A natural identity is `(company_id, integration_id, source_object_type,
source_external_id)`, with source version/event ID for revisions. Never dedupe
by SKU, order number, email or provider ID alone across source accounts.
Webhook retries, polling overlap and historical backfills must not duplicate
normalized activity or future postings. Corrections/reversals must retain
provenance, not overwrite prior posted accounting evidence.

Money uses exact decimal values plus currency, never floating-point totals.
Quantities and exchange rates have explicit precision. Store original
currency amounts independently from any reporting-currency conversion and its
rate/source/date. Record event, effective/accounting, received and settlement
timestamps separately; Company timezone governs summary boundaries. Missing
fees, costs, taxes or inventory values remain unknown, not zero or estimated.

## Future normalized record concepts — not SQL tables yet

Every concept below carries Company and source Integration scope, source
external ID/version, timestamps and provenance. Cross-source identity
resolution is an explicit Company-scoped mapping, not a global customer/SKU
merge.

| Concept | Planned facts and relationships |
| --- | --- |
| Order | Source order/channel, customer reference, dates/status, currency, gross/net amounts; fulfillment and financial lifecycle remain distinct. |
| OrderLine | Order reference, source line/product/variant/SKU, quantity, exact unit price, line net, and allocated discounts/shipping/tax. |
| Customer | Source customer reference and minimal authorized customer attributes; retention/access policy for PII. |
| Product / SKU | Source product/variant/SKU identifiers, optional Company catalog mapping and unit; identical SKU text across integrations is not identity. |
| Payment | Capture/authorization/charge/transfer reference, order links, gross/currency/status and processing time; payment need not equal a full order. |
| Refund | Refund/reversal reference, payment/order/line allocations, amount, tax/shipping/discount adjustments and timing; distinguish pending from settled. |
| Discount | Source promotion/coupon type and line/order allocation, keeping inclusive/exclusive and funding-party semantics. |
| Shipping revenue | Customer shipping charge separate from carrier costs, refunds and any tax on shipping. |
| Sales tax | Jurisdiction/provider tax reference, inclusive/exclusive treatment, collected/refunded amount; withheld/remitted marketplace tax is not assumed to be payout cash. |
| Fee | Marketplace, processing, fulfillment or other fee components; gross/net sign, tax on fees and charge/settlement links. |
| Settlement / payout | Provider statement/transfer ID, covered period, expected/actual gross-to-net components, currency and arrival status; many activities may belong to one payout. |
| Reimbursement / adjustment | Reason/type, related activity if known, signed amount, reserve/hold/chargeback/release distinction; not automatically classified as sales. |
| Inventory movement / cost evidence | SKU/unit/quantity, receipt/sale/return/write-off, source warehouse and optional evidenced unit/total cost and cost method. COGS is recorded only when supported by actual available cost evidence. |
| Activity / allocation link | Typed relationship/allocation among order, payment, refund, fee, adjustment and settlement; prevents counting the same economic event twice. |

An optional normalized Activity identity can provide a common interface to
rules, but orders, captures, payouts and accounting entries remain distinct
facts. Adapters must state whether a source already includes fees/taxes,
whether amounts are gross/net, and how disputes/reserves affect settlements.

## AccountingRule — schema design only

Planned fields:

| Field group | Design |
| --- | --- |
| Identity/ownership | `id`, required `company_id`, rule version, enabled state, priority, effective-from/to, and creator/approval audit. Organization derives from Company. |
| Source selector | Optional exact `source_integration_id` or provider selector, transaction/activity type, and documented source channel scope. Exact source overrides provider-wide matches. |
| Optional criteria | Source product/variant/SKU, normalized catalog mapping, channel/marketplace and explicit predicates. Source product identifiers must be interpreted within the selected Integration. |
| Destination | Required `target_accounting_integration_id` belonging to the same Company; currently planned QBO ledger. One or more target QBO account references, resolved only against that ledger's future Chart of Accounts snapshot. Never hardcode names as stable account identity. |
| Treatment | Balanced debit/credit posting legs, amount-basis selector (gross/net/tax/fee/cost/etc.), sign/reversal treatment, currency and clearing-account behavior. Fees/refunds are not automatically assigned revenue treatment. |
| Aggregation | `NONE`, `BY_ACCOUNT`, `BY_SKU`, `BY_CHANNEL`, `BY_SETTLEMENT`, or explicit combinations, with separate currency/account/sign dimensions and deterministic grouping keys. |
| Posting frequency | `TRANSACTION_LEVEL`, `DAILY_SUMMARY`, `WEEKLY_SUMMARY`, `SETTLEMENT_PAYOUT`; timezone, week boundary/cutoff and settlement finality are explicit. Frequency and grouping are separate choices. |
| Traceability | Rule version and evaluation evidence attached to every resulting intent/batch; changes do not rewrite previously posted results. |

Future rule evaluation must reject ambiguous equal-priority matches, invalid
cross-Company source/destination/account references, inactive destination
accounts, unknown required amounts, incompatible currencies and unbalanced
entries. Unmapped activity remains reviewable and unposted. Provider adapters
do not bypass rule validation. Rules produce previewable accounting intents
before any posting is authorized.

Aggregation, posting frequency and posting idempotency belong in the posting
design; they must not discard transaction-level source evidence. Many
activities can contribute to a summary, and one activity can produce several
balanced legs. Maintain explicit allocation links rather than replacing raw
facts with summaries.

## Reconciliation design — not implemented

Four independently evidenced levels:

```text
Source activity and allocations
  → expected settlement/payout (gross-to-net computation)
  → actual provider payout + bank deposit evidence
  → accounting intent/batch + amounts actually posted to the target ledger
```

The expected payout equation is provider-specific but explicitly decomposes
sales/captures, refunds, discounts, shipping, collected/withheld taxes, fees,
reserves, reimbursements and adjustments. Match the source statement's
definitions; do not silently use one platform's netting semantics for another.

Planned Company-owned ReconciliationRun/Match/Exception concepts retain period,
Integration, currency, expected/observed amounts, tolerances, match evidence,
allocation amounts, reviewer/status, unresolved variance and audit history.
Matches can be many-to-many for split or combined transfers/deposits/postings.
Deposits and posted journals have distinct identities; matching a deposit
alone does not prove correct revenue/tax/fee classification.

Differences such as timing, FX, fees, withholding, reserves, partial refunds,
missing evidence and duplicate activity must remain distinguishable. No
automatic balancing adjustment or journal is created to hide a variance.
Bank evidence remains a future separate ingestion boundary. Never reconcile
across Companies even when the same firm owns both.

## Migration and verification

Development rollout used an additive nullable `integration_id` stage, then
`lib/db/development/backfill-qbo-integrations.sql`, then NOT NULL enforcement.
The backfill is development-only, manually run, idempotent and changes only
metadata linkage. A transaction-rolled-back legacy fixture demonstrated that
token ciphertext, decryption, realm, status and timestamps remain unchanged.
It is not a startup/deploy hook or production migration script.

The development database had no existing Company/QBO records, and the managed
production database is not yet provisioned. Final production schema changes
must use Publish. If a future installation already has legacy QBO records,
review its data-preserving rollout before applying new NOT NULL constraints;
do not run development SQL against production or add startup DDL.

Regression coverage verifies duplicate provider instances, neutral metadata
without fake authorization, cross-tenant/Company access, required QBO identity,
wrong-provider/cross-Company FK rejection, protected identity changes, MEMBER
mutation denial, reconnect identity reuse and existing token-refresh locks.
Only synthetic development fixtures are used and cleaned up.