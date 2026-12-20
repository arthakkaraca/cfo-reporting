import Link from "next/link";
import { requireTenant } from "@/lib/tenant";
import { asc, eq } from "drizzle-orm";
import { db, companiesTable } from "@workspace/db";
export const dynamic = "force-dynamic";
export default async function AnalyticsPicker() {
  // Unlike the connection-management screen, opening reports must never
  // refresh OAuth credentials or make provider requests (including for MEMBER).
  const tenant = await requireTenant();
  const companies = await db.select({ id: companiesTable.id, name: companiesTable.name })
    .from(companiesTable).where(eq(companiesTable.organizationId, tenant.organizationId)).orderBy(asc(companiesTable.name));
  return <main className="co-body">
    <div className="co-eyebrow">Workspace / Choose Company</div>
    <h1>Executive analytics</h1>
    <p className="co-copy">Choose a company for its health score, trends, ratios, drill-downs and benchmarks.</p>
    <div className="workspace-cards">{companies.map((c) => <section className="workspace-card" key={c.id}>
      <h2><Link className="workspace-company-link" href={`/companies/${c.id}`}>{c.name}</Link></h2>
      <p>Health score, alerts, trends, drill-downs and benchmarks.</p>
      <Link className="co-btn co-btn-sm" href={`/companies/${c.id}/analytics`}>Open analytics</Link>
    </section>)}</div>
    {!companies.length ? <p>No companies yet. <Link href="/companies">Open Companies</Link> to add a connection.</p> : null}
  </main>;
}
