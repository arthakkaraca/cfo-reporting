import "server-only";
import { auth, clerkClient } from "@clerk/nextjs/server";
import { and, eq } from "drizzle-orm";
import { pool, db, companiesTable } from "@workspace/db";
import { AccessError, type Tenant } from "../access";
import { resolveTenantMembership } from "../tenant-membership";
import { ensureReportPackSchema } from "../report-packs/store";

/**
 * Who is looking at the client dashboard.
 * - firm: a member of the firm (any role) previewing one of the firm's companies.
 * - client: someone invited by email to specific companies. Clients are never
 *   firm members, so every firm page (which requires membership) stays closed to them.
 */
export type Viewer =
  | { kind: "firm"; tenant: Tenant }
  | { kind: "client"; clerkUserId: string; companyIds: string[] };

const normalize = (email: string) => email.trim().toLowerCase();

async function verifiedEmails(clerkUserId: string): Promise<string[]> {
  const client = await clerkClient();
  const user = await client.users.getUser(clerkUserId);
  return user.emailAddresses.filter(e => e.verification?.status === "verified").map(e => normalize(e.emailAddress));
}

/** Companies a signed-in non-member may see, binding each invitation to the first account that claims it. */
async function clientCompanies(clerkUserId: string): Promise<string[]> {
  await ensureReportPackSchema();
  const emails = await verifiedEmails(clerkUserId);
  if (!emails.length) return [];
  // Claim open invitations for these verified emails (only if not yet claimed by another account).
  await pool.query(`UPDATE client_access SET clerk_user_id = $1, accepted_at = COALESCE(accepted_at, now())
    WHERE email = ANY($2) AND revoked_at IS NULL AND clerk_user_id IS NULL`, [clerkUserId, emails]);
  const { rows } = await pool.query(`SELECT DISTINCT company_id FROM client_access
    WHERE email = ANY($2) AND revoked_at IS NULL AND clerk_user_id = $1`, [clerkUserId, emails]);
  return rows.map(r => r.company_id as string);
}

export async function requireViewer(): Promise<Viewer> {
  const { userId } = await auth();
  if (!userId) throw new AccessError(401, "Sign in to continue.");
  const tenant = await resolveTenantMembership(userId);
  if (tenant) return { kind: "firm", tenant };
  const companyIds = await clientCompanies(userId);
  if (!companyIds.length) throw new AccessError(403, "Your account doesn't have access to a client dashboard yet. Ask your accountant to invite this email address.");
  return { kind: "client", clerkUserId: userId, companyIds };
}

/** The company if this viewer may see it; 404 otherwise (never reveals other clients' companies). */
export async function requireViewerCompany(viewer: Viewer, companyId: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(companyId)) throw new AccessError(404, "Company not found.");
  if (viewer.kind === "client" && !viewer.companyIds.includes(companyId)) throw new AccessError(404, "Company not found.");
  const [company] = await db.select().from(companiesTable).where(viewer.kind === "firm"
    ? and(eq(companiesTable.id, companyId), eq(companiesTable.organizationId, viewer.tenant.organizationId))
    : eq(companiesTable.id, companyId));
  if (!company) throw new AccessError(404, "Company not found.");
  return company;
}
