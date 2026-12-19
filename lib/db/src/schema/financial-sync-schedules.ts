import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, pgTable, smallint, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { companiesTable } from "./companies";
import { integrationProvider, integrationsTable } from "./integrations";
import { statementReportType } from "./reporting";
import { usersTable } from "./users";

export const financialSyncSchedulesTable = pgTable("financial_sync_schedules", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull(),
  companyId: uuid("company_id").notNull(),
  integrationId: uuid("integration_id").notNull(),
  provider: integrationProvider("provider").notNull().default("QUICKBOOKS_ONLINE"),
  sourceIdentity: text("source_identity").notNull(),
  statementType: statementReportType("statement_type").notNull(),
  requestedBasis: text("requested_basis").$type<"Cash" | "Accrual">(),
  authorizedByUserId: uuid("authorized_by_user_id").notNull(),
  enabled: boolean("enabled").notNull().default(false),
  timezone: text("timezone").notNull().default("UTC"),
  runDay: smallint("run_day").notNull().default(2),
  runHourUtc: smallint("run_hour_utc").notNull().default(6),
  lookbackMonths: smallint("lookback_months").notNull().default(1),
  nextRunAt: timestamp("next_run_at", { withTimezone: true, mode: "string" }),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().default(sql`clock_timestamp()`),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull().default(sql`clock_timestamp()`),
}, t => [
  check("financial_sync_schedules_source_identity_check", sql`source_identity ~ '^[0-9a-f]{64}$'`),
  check("financial_sync_schedules_requested_basis_check", sql`requested_basis IN ('Cash', 'Accrual')`),
  check("financial_sync_schedules_timezone_check", sql`timezone = 'UTC'`),
  check("financial_sync_schedules_run_day_check", sql`run_day BETWEEN 1 AND 28`),
  check("financial_sync_schedules_run_hour_utc_check", sql`run_hour_utc BETWEEN 0 AND 23`),
  check("financial_sync_schedules_lookback_months_check", sql`lookback_months BETWEEN 1 AND 24`),
  check("fin_schedule_provider_ck", sql`provider = 'QUICKBOOKS_ONLINE'`),
  check("fin_schedule_enabled_ck", sql`NOT enabled OR next_run_at IS NOT NULL`),
  foreignKey({ name: "financial_sync_schedules_authorized_by_user_id_fkey", columns: [t.authorizedByUserId], foreignColumns: [usersTable.id] }).onDelete("restrict"),
  foreignKey({ name: "fin_schedule_company_org_fk", columns: [t.companyId, t.organizationId], foreignColumns: [companiesTable.id, companiesTable.organizationId] }).onUpdate("restrict").onDelete("restrict"),
  foreignKey({ name: "fin_schedule_integration_fk", columns: [t.integrationId, t.companyId, t.provider], foreignColumns: [integrationsTable.id, integrationsTable.companyId, integrationsTable.provider] }).onUpdate("restrict").onDelete("restrict"),
  unique("fin_schedule_scope_uq").on(t.id, t.organizationId, t.companyId, t.integrationId, t.sourceIdentity, t.statementType, t.authorizedByUserId),
  uniqueIndex("fin_schedule_one_enabled_idx").on(t.companyId, t.integrationId, t.statementType).where(sql`enabled`),
  index("fin_schedule_due_idx").on(t.nextRunAt, t.id).where(sql`enabled`),
]);
export type FinancialSyncSchedule = typeof financialSyncSchedulesTable.$inferSelect;
export type InsertFinancialSyncSchedule = typeof financialSyncSchedulesTable.$inferInsert;
