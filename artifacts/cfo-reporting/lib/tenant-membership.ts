import "server-only";
import { asc, eq, sql } from "drizzle-orm";
import { db, usersTable, organizationsTable, organizationMembershipsTable, companiesTable } from "@workspace/db";
import { type Tenant } from "./access";
import { canBootstrapFirm } from "./bootstrap-policy";

// Internal adapter: clerkId must come from server-side Clerk auth(), never a
// request body. PostgreSQL remains the sole source of firm roles/membership.
export async function resolveTenantMembership(clerkId: string): Promise<Tenant | null> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(624910001)`);
    await tx.insert(usersTable).values({ clerkId }).onConflictDoNothing();
    const [user] = await tx.select().from(usersTable).where(eq(usersTable.clerkId, clerkId));
    if (!user) throw new Error("User provisioning failed.");
    const [existingOrg] = await tx.select({ id: organizationsTable.id }).from(organizationsTable).limit(1);
    if (!existingOrg && canBootstrapFirm(clerkId, process.env.CFO_FIRST_OWNER_CLERK_USER_ID)) {
      const [organization] = await tx.insert(organizationsTable).values({ name: "AThakkar Accounting / CFO Firm" }).returning();
      if (!organization) throw new Error("Organization provisioning failed.");
      await tx.insert(organizationMembershipsTable).values({ userId: user.id, organizationId: organization.id, role: "OWNER" });
      await tx.insert(companiesTable).values(["Brava", "PSI", "Client C"].map((name) => ({ name, organizationId: organization.id })));
    }
    const [membership] = await tx.select({
      userId: usersTable.id, organizationId: organizationsTable.id,
      organizationName: organizationsTable.name, role: organizationMembershipsTable.role,
    }).from(organizationMembershipsTable)
      .innerJoin(usersTable, eq(usersTable.id, organizationMembershipsTable.userId))
      .innerJoin(organizationsTable, eq(organizationsTable.id, organizationMembershipsTable.organizationId))
      .where(eq(usersTable.id, user.id))
      .orderBy(asc(organizationMembershipsTable.createdAt), asc(organizationsTable.id)).limit(1);
    return membership ?? null;
  });
}
