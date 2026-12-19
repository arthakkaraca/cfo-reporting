import { sql } from "drizzle-orm";
import { bigint, boolean, check, date, foreignKey, index, integer, jsonb, pgTable, smallint, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { companiesTable } from "./companies";
import { integrationsTable } from "./integrations";
import { syncRunsTable } from "./accounts";
import { statementReportType } from "./reporting";
import { financialSyncJobsTable as jobs } from "./financial-sync-jobs";
import { financialXid8 } from "./financial-statement-types";

export const financialStatementSnapshotsTable = pgTable("financial_statement_snapshots", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull(),
  companyId: uuid("company_id").notNull(),
  integrationId: uuid("integration_id").notNull(),
  sourceIdentity: text("source_identity").notNull(),
  jobId: uuid("job_id").notNull(),
  jobAttempt: integer("job_attempt").notNull(),
  leaseId: uuid("lease_id").notNull(),
  leaseGeneration: bigint("lease_generation", { mode: "bigint" }).notNull(),
  syncRunId: uuid("sync_run_id").notNull(),
  statementType: statementReportType("statement_type").notNull(),
  requestedMonth: date("requested_month", { mode: "string" }).notNull(),
  periodKind: text("period_kind").$type<"MONTHLY" | "FISCAL_YTD" | "AS_OF">().notNull(),
  periodMonth: date("period_month", { mode: "string" }).notNull(),
  periodStart: date("period_start", { mode: "string" }),
  periodEnd: date("period_end", { mode: "string" }).notNull(),
  accountingBasis: text("accounting_basis").$type<"Cash" | "Accrual">().notNull(),
  currency: text("currency"),
  sourceEnvironment: text("source_environment").notNull().default("QBO_SANDBOX"),
  providerMinorVersion: integer("provider_minor_version").notNull().default(75),
  fiscalYearStartMonth: smallint("fiscal_year_start_month").notNull(),
  sourceGeneratedAt: timestamp("source_generated_at", { withTimezone: true, mode: "string" }),
  capturedAt: timestamp("captured_at", { withTimezone: true, mode: "string" }).notNull(),
  schemaVersion: smallint("schema_version").notNull().default(1),
  parserVersion: text("parser_version").notNull(),
  qualityStatus: text("quality_status").$type<"RECONCILED" | "NO_ACTIVITY" | "UNRECONCILED" | "UNSUPPORTED">().notNull(),
  noReportData: boolean("no_report_data").notNull().default(false),
  diagnosticCode: text("diagnostic_code"),
  sourceReport: jsonb("source_report").$type<Record<string, unknown>>().notNull(),
  // No fake DDL defaults: BEFORE INSERT assigns both. Explicit SQL NULL is
  // emitted when omitted by Drizzle, then replaced before NOT NULL validation.
  sourcePayloadSha256: text("source_payload_sha256").notNull().$defaultFn(() => sql`NULL`),
  expectedLineCount: integer("expected_line_count").notNull(),
  ingestXid: financialXid8("ingest_xid").notNull().$defaultFn(() => sql`NULL`),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().default(sql`clock_timestamp()`),
}, t => [
  check("financial_statement_snapshots_source_identity_check", sql`source_identity ~ '^[0-9a-f]{64}$'`),
  check("financial_statement_snapshots_job_attempt_check", sql`job_attempt > 0`),
  check("financial_statement_snapshots_lease_generation_check", sql`lease_generation > 0`),
  check("financial_statement_snapshots_period_kind_check", sql`period_kind IN ('MONTHLY', 'FISCAL_YTD', 'AS_OF')`),
  check("financial_statement_snapshots_period_month_check", sql`extract(day FROM period_month) = 1 AND period_month >= DATE '1899-01-01' AND period_month < DATE '2200-01-01'`),
  check("financial_statement_snapshots_accounting_basis_check", sql`accounting_basis IN ('Cash', 'Accrual')`),
  check("financial_statement_snapshots_currency_check", sql`currency ~ '^[A-Z]{3}$'`),
  check("financial_statement_snapshots_source_environment_check", sql`source_environment = 'QBO_SANDBOX'`),
  check("financial_statement_snapshots_provider_minor_version_check", sql`provider_minor_version > 0`),
  check("financial_statement_snapshots_fiscal_year_start_month_check", sql`fiscal_year_start_month BETWEEN 1 AND 12`),
  check("financial_statement_snapshots_source_generated_at_check", sql`source_generated_at IS NULL OR isfinite(source_generated_at)`),
  check("financial_statement_snapshots_captured_at_check", sql`isfinite(captured_at)`),
  check("financial_statement_snapshots_schema_version_check", sql`schema_version = 1`),
  check("financial_statement_snapshots_parser_version_check", sql`length(parser_version) BETWEEN 1 AND 100`),
  check("financial_statement_snapshots_quality_status_check", sql`quality_status IN ('RECONCILED', 'NO_ACTIVITY', 'UNRECONCILED', 'UNSUPPORTED')`),
  check("financial_statement_snapshots_diagnostic_code_check", sql`length(diagnostic_code) <= 100`),
  check("financial_statement_snapshots_source_report_check", sql`jsonb_typeof(source_report) = 'object' AND octet_length(source_report::text) <= 10000000`),
  check("financial_statement_snapshots_source_payload_sha256_check", sql`source_payload_sha256 ~ '^[0-9a-f]{64}$'`),
  check("financial_statement_snapshots_expected_line_count_check", sql`expected_line_count BETWEEN 0 AND 100100`),
  check("fin_snapshot_month_ck", sql`period_month <= requested_month AND period_end = (period_month + INTERVAL '1 month - 1 day')::date`),
  check("fin_snapshot_period_ck", sql`(statement_type = 'PROFIT_AND_LOSS' AND ((period_kind = 'MONTHLY' AND period_start IS NOT NULL AND period_start = period_month) OR (period_kind = 'FISCAL_YTD' AND period_start IS NOT NULL AND period_month = requested_month AND period_start = make_date(extract(year FROM period_month)::integer - CASE WHEN extract(month FROM period_month) < fiscal_year_start_month THEN 1 ELSE 0 END, fiscal_year_start_month, 1)))) OR (statement_type = 'BALANCE_SHEET' AND period_kind = 'AS_OF' AND period_start IS NULL AND period_month = requested_month)`),
  check("fin_snapshot_quality_ck", sql`(quality_status = 'NO_ACTIVITY' AND no_report_data) OR (quality_status = 'RECONCILED' AND NOT no_report_data) OR quality_status IN ('UNRECONCILED', 'UNSUPPORTED')`),
  check("fin_snapshot_source_time_ck", sql`quality_status = 'UNSUPPORTED' OR (source_generated_at IS NOT NULL AND currency IS NOT NULL)`),
  foreignKey({ name: "fin_snapshot_job_fk", columns: [t.jobId, t.organizationId, t.companyId, t.integrationId, t.sourceIdentity, t.statementType, t.requestedMonth, t.accountingBasis], foreignColumns: [jobs.id, jobs.organizationId, jobs.companyId, jobs.integrationId, jobs.sourceIdentity, jobs.statementType, jobs.reportingMonth, jobs.accountingBasis] }).onUpdate("restrict").onDelete("restrict"),
  foreignKey({ name: "fin_snapshot_company_org_fk", columns: [t.companyId, t.organizationId], foreignColumns: [companiesTable.id, companiesTable.organizationId] }).onUpdate("restrict").onDelete("restrict"),
  foreignKey({ name: "fin_snapshot_integration_fk", columns: [t.integrationId, t.companyId], foreignColumns: [integrationsTable.id, integrationsTable.companyId] }).onUpdate("restrict").onDelete("restrict"),
  foreignKey({ name: "fin_snapshot_run_fk", columns: [t.syncRunId, t.companyId], foreignColumns: [syncRunsTable.id, syncRunsTable.companyId] }).onUpdate("restrict").onDelete("restrict"),
  unique("fin_snapshot_period_attempt_uq").on(t.jobId, t.jobAttempt, t.periodKind, t.periodMonth),
  unique("fin_snapshot_line_scope_uq").on(t.id, t.organizationId, t.companyId, t.integrationId, t.statementType, t.expectedLineCount),
  index("fin_snapshot_history_idx").on(t.organizationId, t.companyId, t.integrationId, t.sourceIdentity, t.statementType, t.periodKind, t.periodMonth, t.accountingBasis, t.currency, t.capturedAt.desc().nullsFirst(), t.id.desc().nullsFirst()),
  index("fin_snapshot_usable_idx").on(t.organizationId, t.companyId, t.integrationId, t.sourceIdentity, t.statementType, t.periodKind, t.periodMonth, t.accountingBasis, t.currency, t.capturedAt.desc().nullsFirst(), t.id.desc().nullsFirst()).where(sql`quality_status IN ('RECONCILED', 'NO_ACTIVITY')`),
  index("fin_snapshot_run_idx").on(t.syncRunId, t.companyId),
]);
export type FinancialStatementSnapshot = typeof financialStatementSnapshotsTable.$inferSelect;
export type InsertFinancialStatementSnapshot = Omit<typeof financialStatementSnapshotsTable.$inferInsert, "ingestXid" | "sourcePayloadSha256">;
