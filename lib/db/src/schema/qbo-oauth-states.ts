import { pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { usersTable } from "./users";
import { organizationsTable } from "./organizations";
import { companiesTable } from "./companies";

export const qboOAuthStatesTable = pgTable("qbo_oauth_states", {
  stateHash: text("state_hash").primaryKey(),
  userId: uuid("user_id").notNull().references(() => usersTable.id),
  organizationId: uuid("organization_id").notNull().references(() => organizationsTable.id),
  companyId: uuid("company_id").references(() => companiesTable.id),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});
export const insertQboOAuthStateSchema = createInsertSchema(qboOAuthStatesTable);
export type QboOAuthState = typeof qboOAuthStatesTable.$inferSelect;
export type InsertQboOAuthState = typeof qboOAuthStatesTable.$inferInsert;