import { foreignKey, integer, pgEnum, pgTable, primaryKey, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { organizationsTable } from "./organizations";
import { companiesTable } from "./companies";
import { accountsTable } from "./accounts";
import { usersTable } from "./users";

export const reportLineKind = pgEnum("report_line_kind", ["DETAIL", "SUBTOTAL", "CALCULATED"]);
export const statementReportType = pgEnum("statement_report_type", ["PROFIT_AND_LOSS", "BALANCE_SHEET"]);
export const reportTemplatesTable = pgTable("report_templates", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull().references(() => organizationsTable.id),
  key: text("key").notNull(),
  name: text("name").notNull(),
  reportType: statementReportType("report_type").notNull().default("PROFIT_AND_LOSS"),
  defaultsVersion: integer("defaults_version").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [unique("templates_org_key_unique").on(t.organizationId, t.key), unique("templates_id_org_unique").on(t.id, t.organizationId)]);

export const reportSectionsTable = pgTable("report_sections", {
  id: uuid("id").primaryKey().defaultRandom(),
  templateId: uuid("template_id").notNull().references(() => reportTemplatesTable.id),
  name: text("name").notNull(),
  position: integer("position").notNull(),
}, (t) => [unique("sections_id_template_unique").on(t.id, t.templateId)]);

export const reportLinesTable = pgTable("report_lines", {
  id: uuid("id").primaryKey().defaultRandom(),
  templateId: uuid("template_id").notNull().references(() => reportTemplatesTable.id),
  sectionId: uuid("section_id").notNull(),
  parentLineId: uuid("parent_line_id"),
  name: text("name").notNull(),
  kind: reportLineKind("kind").notNull().default("DETAIL"),
  calculationKey: text("calculation_key"),
  position: integer("position").notNull(),
}, (t) => [
  unique("lines_id_template_unique").on(t.id, t.templateId),
  foreignKey({ columns: [t.sectionId, t.templateId], foreignColumns: [reportSectionsTable.id, reportSectionsTable.templateId], name: "lines_section_template_fk" }),
  // Template-scoped parent FK enforces tenant isolation. The editing service
  // additionally validates same-section ancestry and rejects cycles.
  foreignKey({ columns: [t.parentLineId, t.templateId], foreignColumns: [t.id, t.templateId], name: "lines_parent_scope_fk" }),
]);

export const companyReportTemplatesTable = pgTable("company_report_templates", {
  companyId: uuid("company_id").primaryKey(),
  organizationId: uuid("organization_id").notNull(),
  templateId: uuid("template_id").notNull(),
}, (t) => [
  // Preserve the production P&L primary key and every existing FK target.
  unique("company_templates_company_template_unique").on(t.companyId, t.templateId),
  foreignKey({ columns: [t.companyId, t.organizationId], foreignColumns: [companiesTable.id, companiesTable.organizationId], name: "company_templates_company_org_fk" }),
  foreignKey({ columns: [t.templateId, t.organizationId], foreignColumns: [reportTemplatesTable.id, reportTemplatesTable.organizationId], name: "company_templates_template_org_fk" }),
]);

export const accountMappingsTable = pgTable("account_mappings", {
  companyId: uuid("company_id").notNull(),
  accountId: uuid("account_id").notNull(),
  templateId: uuid("template_id").notNull(),
  reportLineId: uuid("report_line_id").notNull(),
  mappedByUserId: uuid("mapped_by_user_id").notNull().references(() => usersTable.id),
  mappedAt: timestamp("mapped_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.companyId, t.accountId] }),
  foreignKey({ columns: [t.companyId, t.templateId], foreignColumns: [companyReportTemplatesTable.companyId, companyReportTemplatesTable.templateId], name: "mappings_company_template_fk" }),
  foreignKey({ columns: [t.accountId, t.companyId], foreignColumns: [accountsTable.id, accountsTable.companyId], name: "mappings_account_company_fk" }),
  foreignKey({ columns: [t.reportLineId, t.templateId], foreignColumns: [reportLinesTable.id, reportLinesTable.templateId], name: "mappings_line_template_fk" }),
]);

// Additive Balance Sheet storage leaves the production P&L tables, rows,
// primary keys, unique keys, and referencing foreign keys untouched.
export const companyBalanceSheetTemplatesTable = pgTable("company_balance_sheet_templates", {
  companyId: uuid("company_id").primaryKey(),
  organizationId: uuid("organization_id").notNull(),
  templateId: uuid("template_id").notNull(),
}, (t) => [
  unique("balance_templates_company_template_unique").on(t.companyId, t.templateId),
  foreignKey({ columns: [t.companyId, t.organizationId], foreignColumns: [companiesTable.id, companiesTable.organizationId], name: "balance_templates_company_org_fk" }),
  foreignKey({ columns: [t.templateId, t.organizationId], foreignColumns: [reportTemplatesTable.id, reportTemplatesTable.organizationId], name: "balance_templates_template_org_fk" }),
]);

export const balanceSheetAccountMappingsTable = pgTable("balance_sheet_account_mappings", {
  companyId: uuid("company_id").notNull(),
  accountId: uuid("account_id").notNull(),
  templateId: uuid("template_id").notNull(),
  reportLineId: uuid("report_line_id").notNull(),
  mappedByUserId: uuid("mapped_by_user_id").notNull().references(() => usersTable.id),
  mappedAt: timestamp("mapped_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.companyId, t.accountId] }),
  foreignKey({ columns: [t.companyId, t.templateId], foreignColumns: [companyBalanceSheetTemplatesTable.companyId, companyBalanceSheetTemplatesTable.templateId], name: "balance_mappings_company_template_fk" }),
  foreignKey({ columns: [t.accountId, t.companyId], foreignColumns: [accountsTable.id, accountsTable.companyId], name: "balance_mappings_account_company_fk" }),
  foreignKey({ columns: [t.reportLineId, t.templateId], foreignColumns: [reportLinesTable.id, reportLinesTable.templateId], name: "balance_mappings_line_template_fk" }),
]);