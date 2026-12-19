import Link from "next/link";
import { requireTenant } from "@/lib/tenant";
import { asc, eq } from "drizzle-orm";
import { db, companiesTable } from "@workspace/db";
export const dynamic = "force-dynamic";
export default async function FinancialStatementsPicker() {
  // Opening statements never contacts QuickBooks; only saved snapshots are read.
  const tenant = await requireTenant();
  const companies = await db.select({ id: companiesTable.id, name: companiesTable.name })
    .from(companiesTable).where(eq(companiesTable.organizationId, tenant.organizationId)).orderBy(asc(companiesTable.name));
  return <main className="co-body">
    <div className="co-eyebrow">Workspace / Choose Company</div>
    <h1>Financial Statements</h1>
    <p className="co-copy">Choose a Company. Monthly Profit and Loss and Balance Sheet from saved QuickBooks snapshots, on a cash or accrual basis.</p>
    <div className="workspace-cards">{companies.map((c) => <section className="workspace-card" key={c.id}>
      <h2><Link className="workspace-company-link" href={`/companies/${c.id}`}>{c.name}</Link></h2>
      <p>Review saved statements and reconciliation checks. Owners and admins can synchronize connected companies manually.</p>
      <Link className="co-btn co-btn-sm" href={`/companies/${c.id}/financial-statements`} data-testid={`link-statements-${c.id}`}>Open Financial Statements</Link>
    </section>)}</div>
    {!companies.length ? <p>No companies yet. <Link href="/companies">Open Companies</Link> to add a connection.</p> : null}
  </main>;
}
