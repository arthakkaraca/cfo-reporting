import { check, foreignKey, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { companiesTable } from "./companies";
import { integrationProvider, integrationsTable } from "./integrations";

export const qboConnectionStatus = pgEnum("qbo_connection_status", ["connected", "reconnect_required"]);
export const qboConnectionsTable = pgTable("qbo_connections", {
  companyId: uuid("company_id").primaryKey().references(() => companiesTable.id),
  // Preserve the existing one-accounting-ledger-per-company policy and
  // company-bound encryption; the generic Integration model is many-to-one.
  integrationId: uuid("integration_id").notNull().unique(),
  provider: integrationProvider("provider").notNull().default("QUICKBOOKS_ONLINE"),
  realmId: text("realm_id").notNull().unique(),
  status: qboConnectionStatus("status").notNull().default("connected"),
  encryptedAccessToken: text("encrypted_access_token").notNull(),
  encryptedRefreshToken: text("encrypted_refresh_token").notNull(),
  accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }).notNull(),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }).notNull(),
  connectedAt: timestamp("connected_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  lastRefreshedAt: timestamp("last_refreshed_at", { withTimezone: true }),
  lastSuccessfulSyncAt: timestamp("last_successful_sync_at", { withTimezone: true }),
}, (table) => [
  check("qbo_connections_provider_check", sql`${table.provider} = 'QUICKBOOKS_ONLINE'`),
  foreignKey({
    name: "qbo_connections_integration_scope_fk",
    columns: [table.integrationId, table.companyId, table.provider],
    foreignColumns: [integrationsTable.id, integrationsTable.companyId, integrationsTable.provider],
  }),
]);
export const insertQboConnectionSchema = createInsertSchema(qboConnectionsTable);
export type QboConnection = typeof qboConnectionsTable.$inferSelect;
export type InsertQboConnection = typeof qboConnectionsTable.$inferInsert;