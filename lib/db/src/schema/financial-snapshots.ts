import { foreignKey, index, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { companiesTable } from "./companies";
import { integrationsTable } from "./integrations";
import { usersTable } from "./users";

// Append-only from the financial refresh service; no account or mapping writes.
// Amounts in this structured source snapshot are exact decimal strings.
export const financialReportSnapshotsTable = pgTable("financial_report_snapshots", {
  id: uuid("id").primaryKey().defaultRandom(),
  companyId: uuid("company_id").notNull(),
  organizationId: uuid("organization_id").notNull(),
  integrationId: uuid("integration_id").notNull(),
  sourceIdentity: text("source_identity").notNull(),
  month: text("month").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
  initiatedByUserId: uuid("initiated_by_user_id").notNull().references(() => usersTable.id),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [
  index("financial_snapshots_company_month_fetched_idx").on(t.companyId, t.month, t.fetchedAt),
  foreignKey({ columns: [t.companyId, t.organizationId], foreignColumns: [companiesTable.id, companiesTable.organizationId], name: "financial_snapshots_company_org_fk" }),
  foreignKey({ columns: [t.integrationId, t.companyId], foreignColumns: [integrationsTable.id, integrationsTable.companyId], name: "financial_snapshots_integration_company_fk" }),
]);
export type FinancialReportSnapshotRecord = typeof financialReportSnapshotsTable.$inferSelect;