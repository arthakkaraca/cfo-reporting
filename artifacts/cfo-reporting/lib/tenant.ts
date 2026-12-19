import "server-only";
import { auth } from "@clerk/nextjs/server";
import { cache } from "react";
import { resolveTenantMembership } from "./tenant-membership";
import { AccessError, type Tenant } from "./access";
export { AccessError, requireCompany, requireConnectionManager, type Tenant } from "./access";

// Identity is verified by Clerk on the server; browser identity/tenant fields
// are never used. Bootstrap is operator-designated and serialized in PostgreSQL.
export const requireTenant = cache(async (): Promise<Tenant> => {
  const { userId: clerkId } = await auth();
  if (!clerkId) throw new AccessError(401, "Sign in to continue.");
  const membership = await resolveTenantMembership(clerkId);
  // Commit user provisioning even when the user has no membership yet.
  if (!membership) throw new AccessError(403, "Your account has no firm membership. Ask the firm owner to grant access.");
  return membership;
});
