import { pgEnum, pgTable, primaryKey, timestamp, uuid } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { usersTable } from "./users";
import { organizationsTable } from "./organizations";

export const membershipRole = pgEnum("membership_role", ["OWNER", "ADMIN", "MEMBER"]);
export const organizationMembershipsTable = pgTable("organization_memberships", {
  userId: uuid("user_id").notNull().references(() => usersTable.id),
  organizationId: uuid("organization_id").notNull().references(() => organizationsTable.id),
  role: membershipRole("role").notNull().default("MEMBER"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [primaryKey({ columns: [table.userId, table.organizationId] })]);
export const insertMembershipSchema = createInsertSchema(organizationMembershipsTable).omit({ createdAt: true });
export type OrganizationMembership = typeof organizationMembershipsTable.$inferSelect;
export type InsertOrganizationMembership = typeof organizationMembershipsTable.$inferInsert;