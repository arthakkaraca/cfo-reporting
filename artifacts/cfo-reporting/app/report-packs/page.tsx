import Link from "next/link";
import { requireTenant } from "@/lib/tenant";
import { asc, eq } from "drizzle-orm";
import { db, companiesTable } from "@workspace/db";
export const dynamic = "force-dynamic";
export default async function ReportPacksPicker({ searchParams }: { searchParams: Promise<{ google?: string; reason?: string }> }) {
  const tenant = await requireTenant();
  const q = await searchParams;
  const companies = await db.select({ id: companiesTable.id, name: companiesTable.name })
    .from(companiesTable).where(eq(companiesTable.organizationId, tenant.organizationId)).orderBy(asc(companiesTable.name));
  return <main className="co-body">
    <div className="co-eyebrow">Reporting / Choose Company</div>
    <h1>Report Packs</h1>
    <p className="co-copy">Choose a company to generate its monthly report pack as a Google Sheet.</p>
    {q.google === "connected" ? <div className="co-notice" style={{ marginTop: 16 }}>Google Drive is connected.</div> : null}
    {q.google === "error" ? <div className="co-notice is-error" style={{ marginTop: 16 }}>Google could not be connected{q.reason ? ` (${String(q.reason).slice(0, 40)})` : ""}. Open a company and try again.</div> : null}
    <div className="workspace-cards">{companies.map((c) => <section className="workspace-card" key={c.id}>
      <h2>{c.name}</h2>
      <p>Generate KPI, P&amp;L, Balance Sheet, Cash Flow and aging reports for any month.</p>
      <Link className="co-btn co-btn-sm" href={`/companies/${c.id}/report-packs`}>Open Report Packs</Link>
    </section>)}</div>
    {!companies.length ? <p>No companies yet. <Link href="/companies">Open Companies</Link> to add a connection.</p> : null}
  </main>;
}
