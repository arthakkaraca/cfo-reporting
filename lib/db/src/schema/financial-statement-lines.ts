import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, numeric, pgTable, text, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { statementReportType } from "./reporting";
import { financialStatementSnapshotsTable as snapshots } from "./financial-statement-snapshots";
import { financialCalculatedAmount, financialSourceAmount } from "./financial-statement-types";

// Read/insert metadata only. UPDATE/DELETE prevention and same-transaction
// insertion checks require the reviewed SQL triggers; schema push is forbidden.
export const financialStatementLinesTable = pgTable("financial_statement_lines", {
  id: uuid("id").primaryKey().defaultRandom(),
  snapshotId: uuid("snapshot_id").notNull(),
  organizationId: uuid("organization_id").notNull(),
  companyId: uuid("company_id").notNull(),
  integrationId: uuid("integration_id").notNull(),
  statementType: statementReportType("statement_type").notNull(),
  lineOrdinal: integer("line_ordinal").notNull(),
  snapshotExpectedLineCount: integer("snapshot_expected_line_count").notNull(),
  lineKey: text("line_key").notNull(),
  sourcePath: text("source_path").notNull(),
  rowKind: text("row_kind").$type<"ACCOUNT" | "SYSTEM" | "CONTROL">().notNull(),
  qboAccountId: text("qbo_account_id"),
  sourceName: text("source_name").notNull(),
  sectionCode: text("section_code"),
  controlKey: text("control_key"),
  reportedAmount: financialSourceAmount("reported_amount"),
  calculatedAmount: financialCalculatedAmount("calculated_amount"),
  difference: numeric("difference").generatedAlwaysAs(sql`calculated_amount - reported_amount`),
}, t => [
  check("financial_statement_lines_snapshot_expected_line_count_check", sql`snapshot_expected_line_count BETWEEN 1 AND 100100`),
  check("financial_statement_lines_line_key_check", sql`length(line_key) BETWEEN 1 AND 300`),
  check("financial_statement_lines_source_path_check", sql`length(source_path) BETWEEN 1 AND 2000`),
  check("financial_statement_lines_row_kind_check", sql`row_kind IN ('ACCOUNT', 'SYSTEM', 'CONTROL')`),
  check("financial_statement_lines_qbo_account_id_check", sql`length(qbo_account_id) BETWEEN 1 AND 200`),
  check("financial_statement_lines_source_name_check", sql`length(source_name) BETWEEN 1 AND 1000`),
  check("financial_statement_lines_control_key_check", sql`control_key ~ '^[A-Z][A-Z0-9_]{0,99}$'`),
  foreignKey({ name: "fin_line_parent_fk", columns: [t.snapshotId, t.organizationId, t.companyId, t.integrationId, t.statementType, t.snapshotExpectedLineCount], foreignColumns: [snapshots.id, snapshots.organizationId, snapshots.companyId, snapshots.integrationId, snapshots.statementType, snapshots.expectedLineCount] }).onUpdate("restrict").onDelete("restrict"),
  check("fin_line_ordinal_ck", sql`line_ordinal >= 0 AND line_ordinal < snapshot_expected_line_count`),
  unique("fin_line_ordinal_uq").on(t.snapshotId, t.lineOrdinal),
  check("fin_line_kind_ck", sql`(row_kind = 'ACCOUNT' AND qbo_account_id IS NOT NULL AND section_code IS NOT NULL AND control_key IS NULL AND reported_amount IS NOT NULL AND calculated_amount IS NULL) OR (row_kind = 'SYSTEM' AND statement_type = 'BALANCE_SHEET' AND qbo_account_id IS NULL AND section_code IS NOT NULL AND section_code = 'Equity' AND control_key IS NULL AND reported_amount IS NOT NULL AND calculated_amount IS NULL) OR (row_kind = 'CONTROL' AND qbo_account_id IS NULL AND section_code IS NULL AND control_key IS NOT NULL AND calculated_amount IS NOT NULL)`),
  check("fin_line_section_ck", sql`section_code IS NULL OR (statement_type = 'PROFIT_AND_LOSS' AND section_code IN ('Income', 'COGS', 'Expenses', 'OtherIncome', 'OtherExpenses')) OR (statement_type = 'BALANCE_SHEET' AND section_code IN ('Assets', 'Liabilities', 'Equity'))`),
  unique("fin_line_key_uq").on(t.snapshotId, t.lineKey),
  uniqueIndex("fin_line_account_uq").on(t.snapshotId, t.qboAccountId).where(sql`row_kind = 'ACCOUNT'`),
  uniqueIndex("fin_line_control_uq").on(t.snapshotId, t.controlKey).where(sql`row_kind = 'CONTROL'`),
  index("fin_line_company_account_idx").on(t.organizationId, t.companyId, t.integrationId, t.qboAccountId, t.snapshotId).where(sql`row_kind = 'ACCOUNT'`),
]);
export type FinancialStatementLine = typeof financialStatementLinesTable.$inferSelect;
export type InsertFinancialStatementLine = typeof financialStatementLinesTable.$inferInsert;
