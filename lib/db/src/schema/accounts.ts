import { boolean, foreignKey, index, integer, jsonb, numeric, pgEnum, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { companiesTable } from "./companies";
import { integrationsTable } from "./integrations";
import { usersTable } from "./users";

export const syncRunStatus = pgEnum("sync_run_status", ["running", "succeeded", "failed"]);
export const syncRunsTable = pgTable("sync_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  companyId: uuid("company_id").notNull().references(() => companiesTable.id),
  integrationId: uuid("integration_id").notNull(),
  syncType: text("sync_type").notNull(),
  initiatedByUserId: uuid("initiated_by_user_id").notNull().references(() => usersTable.id),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  status: syncRunStatus("status").notNull().default("running"),
  recordsRetrieved: integer("records_retrieved").notNull().default(0),
  recordsCreated: integer("records_created").notNull().default(0),
  recordsUpdated: integer("records_updated").notNull().default(0),
  recordsDeactivated: integer("records_deactivated").notNull().default(0),
  errorCode: text("error_code"),
  errorMessage: text("error_message"),
}, (t) => [
  unique("sync_runs_id_company_unique").on(t.id, t.companyId),
  index("sync_runs_company_started_idx").on(t.companyId, t.startedAt),
  foreignKey({ columns: [t.integrationId, t.companyId], foreignColumns: [integrationsTable.id, integrationsTable.companyId], name: "sync_runs_integration_scope_fk" }),
]);

export const accountsTable = pgTable("accounts", {
  id: uuid("id").primaryKey().defaultRandom(),
  companyId: uuid("company_id").notNull().references(() => companiesTable.id),
  integrationId: uuid("integration_id").notNull(),
  qboAccountId: text("qbo_account_id").notNull(),
  name: text("name").notNull(),
  fullyQualifiedName: text("fully_qualified_name"),
  accountType: text("account_type").notNull(),
  accountSubType: text("account_sub_type"),
  accountNumber: text("account_number"),
  classification: text("classification"),
  currencyCode: text("currency_code"),
  currencyName: text("currency_name"),
  currentBalance: numeric("current_balance", { precision: 24, scale: 8 }),
  currentBalanceWithSubAccounts: numeric("current_balance_with_sub_accounts", { precision: 24, scale: 8 }),
  subAccount: boolean("sub_account").notNull().default(false),
  parentQboAccountId: text("parent_qbo_account_id"),
  parentAccountId: uuid("parent_account_id"),
  active: boolean("active").notNull(),
  sourcePresent: boolean("source_present").notNull().default(true),
  missingSince: timestamp("missing_since", { withTimezone: true }),
  sourceCreatedAt: timestamp("source_created_at", { withTimezone: true }),
  sourceUpdatedAt: timestamp("source_updated_at", { withTimezone: true }),
  sourceSyncToken: text("source_sync_token"),
  sourceFingerprint: text("source_fingerprint").notNull(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique("accounts_company_qbo_id_unique").on(t.companyId, t.qboAccountId),
  unique("accounts_id_company_unique").on(t.id, t.companyId),
  index("accounts_company_type_idx").on(t.companyId, t.accountType),
  foreignKey({ columns: [t.integrationId, t.companyId], foreignColumns: [integrationsTable.id, integrationsTable.companyId], name: "accounts_integration_scope_fk" }),
  foreignKey({ columns: [t.parentAccountId, t.companyId], foreignColumns: [t.id, t.companyId], name: "accounts_parent_company_fk" }),
]);

export const accountSourceEventsTable = pgTable("account_source_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  companyId: uuid("company_id").notNull(),
  accountId: uuid("account_id").notNull(),
  syncRunId: uuid("sync_run_id").notNull(),
  eventType: text("event_type").notNull(),
  sourceSnapshot: jsonb("source_snapshot").notNull(),
  recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  foreignKey({ columns: [t.accountId, t.companyId], foreignColumns: [accountsTable.id, accountsTable.companyId], name: "account_events_account_scope_fk" }),
  foreignKey({ columns: [t.syncRunId, t.companyId], foreignColumns: [syncRunsTable.id, syncRunsTable.companyId], name: "account_events_sync_scope_fk" }),
  index("account_events_company_account_idx").on(t.companyId, t.accountId),
]);