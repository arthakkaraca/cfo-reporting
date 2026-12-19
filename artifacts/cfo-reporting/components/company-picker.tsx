import Link from "next/link";
import { requireTenant } from "@/lib/tenant";
import { listCompanies } from "@/lib/companies";
export default async function CompanyPicker({ reporting = false }: { reporting?: boolean }) {
  const companies = await listCompanies(await requireTenant());
  return <main className="co-body">
    <div className="co-eyebrow">Workspace / Choose Company</div>
    <h1>{reporting ? "Reporting setup & account mapping" : "Chart of Accounts"}</h1>
    <p className="co-copy">Choose a Company. Source accounts and mappings remain Company-specific.</p>
    <div className="workspace-cards">{companies.map((c) => <section className="workspace-card" key={c.id}>
      <h2><Link className="workspace-company-link" href={`/companies/${c.id}`}>{c.name}</Link></h2>
      <p>{c.status === "connected" ? "QuickBooks connected" : c.status === "reconnect_required" ? "QuickBooks reconnect required" : "QuickBooks not connected"}</p>
      <Link className="co-btn co-btn-sm" href={`/companies/${c.id}/${reporting ? "reporting" : "accounts"}`}>{reporting ? "Open account mapping" : "Open Chart of Accounts"}</Link>
    </section>)}</div>
    {!companies.length ? <p>No companies yet. <Link href="/companies">Open Companies</Link> to add a connection.</p> : null}
  </main>;
}