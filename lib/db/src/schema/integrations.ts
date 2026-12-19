import { index, pgEnum, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { companiesTable } from "./companies";

export const integrationProvider = pgEnum("integration_provider", [
  "QUICKBOOKS_ONLINE", "SHOPIFY", "AMAZON_SP_API", "STRIPE", "OTHER",
]);

// Company owns provider instances. There is deliberately no unique constraint
// on (company_id, provider): a business may have several stores or processors.
// Credentials belong in provider-specific encrypted connection records, not
// this safe, integration-neutral identity/metadata table.
export const integrationsTable = pgTable("integrations", {
  id: uuid("id").primaryKey().defaultRandom(),
  companyId: uuid("company_id").notNull().references(() => companiesTable.id),
  provider: integrationProvider("provider").notNull(),
  name: text("name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("integrations_company_provider_idx").on(table.companyId, table.provider),
  unique("integrations_id_company_unique").on(table.id, table.companyId),
  unique("integrations_identity_company_provider_unique").on(table.id, table.companyId, table.provider),
]);

export const insertIntegrationSchema = createInsertSchema(integrationsTable).omit({ id: true, createdAt: true, updatedAt: true });
export type Integration = typeof integrationsTable.$inferSelect;
export type InsertIntegration = typeof integrationsTable.$inferInsert;