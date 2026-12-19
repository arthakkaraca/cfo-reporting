import "server-only";
import { createHash } from "node:crypto";
import { and, eq, gt, lt } from "drizzle-orm";
import { db, qboOAuthStatesTable } from "@workspace/db";
import type { Tenant } from "../tenant";

const hashState = (state: string) => createHash("sha256").update(state).digest("hex");
export async function saveOAuthState(tenant: Tenant, state: string, companyId: string | null) {
  await db.delete(qboOAuthStatesTable).where(lt(qboOAuthStatesTable.expiresAt, new Date()));
  await db.insert(qboOAuthStatesTable).values({
    stateHash: hashState(state), userId: tenant.userId, organizationId: tenant.organizationId,
    companyId, expiresAt: new Date(Date.now() + 10 * 60 * 1000),
  });
}
export async function consumeOAuthState(tenant: Tenant, state: string) {
  const [record] = await db.delete(qboOAuthStatesTable).where(and(
    eq(qboOAuthStatesTable.stateHash, hashState(state)),
    eq(qboOAuthStatesTable.userId, tenant.userId),
    eq(qboOAuthStatesTable.organizationId, tenant.organizationId),
    gt(qboOAuthStatesTable.expiresAt, new Date()),
  )).returning({ companyId: qboOAuthStatesTable.companyId });
  return record;
}