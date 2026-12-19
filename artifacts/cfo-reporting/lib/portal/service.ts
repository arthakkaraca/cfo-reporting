import "server-only";
import { existsSync } from "node:fs";
import path from "node:path";
import { asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { clerkClient } from "@clerk/nextjs/server";
import { pool, db, companiesTable, organizationsTable } from "@workspace/db";
import { requireCompany, requireConnectionManager, type Tenant } from "../access";
import { AccountingError } from "../accounting/errors";
import { ensureReportPackSchema } from "../report-packs/store";
import { requireViewerCompany, type Viewer } from "./access";
import { getPublication } from "../fpa/store";
import type { FpaPayload } from "../fpa/output";
import type { ClientAccessRow, DashboardPayload, PortalView } from "./types";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthLabel = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;

/** Firm logo: drop a file at public/brand/logo.svg (or .png / .jpg) and it appears on the client dashboard. */
export function firmLogoUrl(): string | null {
  for (const name of ["logo.svg", "logo.png", "logo.jpg"]) {
    if (existsSync(path.join(process.cwd(), "public", "brand", name))) {
      const base = process.env.BASE_PATH && process.env.BASE_PATH !== "/" ? process.env.BASE_PATH.replace(/\/$/, "") : "";
      return `${base}/brand/${name}`;
    }
  }
  return null;
}

export async function viewerCompanies(viewer: Viewer) {
  const where = viewer.kind === "firm" ? eq(companiesTable.organizationId, viewer.tenant.organizationId) : inArray(companiesTable.id, viewer.companyIds);
  return db.select({ id: companiesTable.id, name: companiesTable.name }).from(companiesTable).where(where).orderBy(asc(companiesTable.name));
}

export async function getPortalView(viewer: Viewer, companyId: string, requestedMonth?: string): Promise<PortalView> {
  await ensureReportPackSchema();
  const company = await requireViewerCompany(viewer, companyId);
  const [org] = await db.select({ name: organizationsTable.name }).from(organizationsTable).where(eq(organizationsTable.id, company.organizationId));
  const { rows: pubs } = await pool.query(`SELECT month FROM dashboard_publications WHERE company_id = $1 AND organization_id = $2 ORDER BY month DESC`, [company.id, company.organizationId]);
  const months = pubs.map(r => ({ month: r.month as string, label: monthLabel(r.month) }));
  const month = requestedMonth && months.some(m => m.month === requestedMonth) ? requestedMonth : months[0]?.month;
  let selected: PortalView["selected"] = null;
  if (month) {
    const { rows } = await pool.query(`SELECT p.month, p.commentary, p.published_at, s.payload
      FROM dashboard_publications p JOIN report_pack_snapshots s ON s.run_id = p.run_id
      JOIN report_pack_runs r ON r.id = p.run_id AND r.company_id = p.company_id
      WHERE p.company_id = $1 AND p.organization_id = $2 AND p.month = $3`, [company.id, company.organizationId, month]);
    const r = rows[0];
    if (r) selected = { month: r.month, commentary: r.commentary, publishedAt: r.published_at.toISOString(), payload: r.payload as DashboardPayload };
  }
  const pub = await getPublication(company.organizationId, company.id);
  const plan = pub ? { payload: pub.payload as FpaPayload, commentary: pub.commentary, publishedAt: pub.publishedAt } : null;
  return { firmName: org?.name ?? "Your accountant", logoUrl: firmLogoUrl(), company: { id: company.id, name: company.name },
    preview: viewer.kind === "firm", months, selected, plan };
}

// ---- Firm-side actions (OWNER/ADMIN) ----
const action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("publish"), runId: z.string().uuid(), commentary: z.string().max(5000).optional() }).strict(),
  z.object({ action: z.literal("unpublish"), month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) }).strict(),
  z.object({ action: z.literal("invite"), email: z.string().trim().toLowerCase().email().max(254) }).strict(),
  z.object({ action: z.literal("revoke"), id: z.string().uuid() }).strict(),
  z.object({ action: z.literal("list") }).strict(),
]);

export async function listClients(tenant: Tenant, companyId: string): Promise<ClientAccessRow[]> {
  await ensureReportPackSchema();
  const { rows } = await pool.query(`SELECT id, email, created_at, accepted_at, revoked_at FROM client_access
    WHERE organization_id = $1 AND company_id = $2 ORDER BY revoked_at NULLS FIRST, email`, [tenant.organizationId, companyId]);
  return rows.map(r => ({ id: r.id, email: r.email, status: r.revoked_at ? "revoked" : r.accepted_at ? "active" : "invited",
    invitedAt: r.created_at.toISOString(), acceptedAt: r.accepted_at?.toISOString() ?? null }));
}

export async function portalAction(tenant: Tenant, companyId: string, raw: unknown, origin: string): Promise<{ ok: true; clients?: ClientAccessRow[]; message?: string }> {
  const company = await requireCompany(tenant, companyId);
  const parsed = action.safeParse(raw);
  if (!parsed.success) throw new AccountingError(400, "invalid_portal_request", "That request isn't valid. Check the email address or selection and try again.");
  const input = parsed.data;
  if (input.action === "list") return { ok: true, clients: await listClients(tenant, companyId) };
  requireConnectionManager(tenant);
  await ensureReportPackSchema();

  if (input.action === "publish") {
    const { rows } = await pool.query(`SELECT r.month FROM report_pack_runs r JOIN report_pack_snapshots s ON s.run_id = r.id
      WHERE r.id = $1 AND r.company_id = $2 AND r.organization_id = $3 AND r.status = 'succeeded'`, [input.runId, companyId, tenant.organizationId]);
    if (!rows[0]) throw new AccountingError(409, "run_not_publishable", "Only a successful report pack generated after the dashboard was added can be published. Generate the month again, then publish it.");
    const commentary = input.commentary?.trim() || null;
    await pool.query(`INSERT INTO dashboard_publications (company_id, organization_id, month, run_id, commentary, published_by_user_id)
      VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT (company_id, month) DO UPDATE SET run_id = EXCLUDED.run_id, commentary = EXCLUDED.commentary,
        published_by_user_id = EXCLUDED.published_by_user_id, published_at = now()`,
      [companyId, tenant.organizationId, rows[0].month, input.runId, commentary, tenant.userId]);
    return { ok: true, message: `${monthLabel(rows[0].month)} is now on ${company.name}'s dashboard.` };
  }
  if (input.action === "unpublish") {
    await pool.query("DELETE FROM dashboard_publications WHERE company_id = $1 AND organization_id = $2 AND month = $3", [companyId, tenant.organizationId, input.month]);
    return { ok: true, message: `${monthLabel(input.month)} was removed from the client dashboard.` };
  }
  if (input.action === "invite") {
    await pool.query(`INSERT INTO client_access (organization_id, company_id, email, invited_by_user_id) VALUES ($1,$2,$3,$4)
      ON CONFLICT (company_id, email) DO UPDATE SET revoked_at = NULL, invited_by_user_id = EXCLUDED.invited_by_user_id,
        clerk_user_id = CASE WHEN client_access.revoked_at IS NOT NULL THEN NULL ELSE client_access.clerk_user_id END,
        accepted_at = CASE WHEN client_access.revoked_at IS NOT NULL THEN NULL ELSE client_access.accepted_at END`,
      [tenant.organizationId, companyId, input.email, tenant.userId]);
    let message = `Invitation sent to ${input.email}. They'll get an email from the sign-in service with a link to create their account.`;
    try {
      const client = await clerkClient();
      await client.invitations.createInvitation({ emailAddress: input.email, redirectUrl: `${origin}/sign-up`, notify: true, ignoreExisting: true });
    } catch {
      // Already has an account, or invitations are restricted: access still works when they sign in with this email.
      message = `Access granted to ${input.email}. An invitation email could not be sent (they may already have an account), so send them the link ${origin}/portal and ask them to sign in with this email.`;
    }
    return { ok: true, clients: await listClients(tenant, companyId), message };
  }
  await pool.query(`UPDATE client_access SET revoked_at = now() WHERE id = $1 AND company_id = $2 AND organization_id = $3`, [input.id, companyId, tenant.organizationId]);
  return { ok: true, clients: await listClients(tenant, companyId), message: "Access removed. They can no longer open this company's dashboard." };
}
