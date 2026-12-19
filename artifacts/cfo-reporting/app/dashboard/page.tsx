import Link from "next/link";
import { requireTenant } from "@/lib/tenant";
import { listCompanies } from "@/lib/companies";
export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const tenant = await requireTenant(), companies = await listCompanies(tenant);
  const connected = companies.filter((c) => c.status === "connected");
  return <main className="co-body">
    <section className="co-head"><div>
      <div className="co-eyebrow">{tenant.organizationName} / Dashboard</div>
      <h1>Clarity starts here.</h1>
      <p className="co-copy">Manage your client companies, sync their QuickBooks Chart of Accounts, and organize management-reporting mappings.</p>
    </div><Link href="/companies" className="co-btn">View companies</Link></section>
    <div className="workspace-cards">
      {connected.map((company) => <section className="workspace-card" key={company.id}>
        <div className="co-eyebrow">Connected QuickBooks company</div>
        <h2><Link className="workspace-company-link" href={`/companies/${company.id}`}>{company.name}</Link></h2>
        <p>QuickBooks Online is connected. Open this Company to view its accounts or synchronize its Chart of Accounts.</p>
        <Link className="co-btn co-btn-sm" href={`/companies/${company.id}`}>Open Company</Link>
        <Link className="co-btn co-btn-sm co-btn-quiet" href={`/companies/${company.id}/accounts`}>Chart of Accounts</Link>
      </section>)}
      {!connected.length ? <section className="workspace-card"><h2>No connected companies yet</h2><p>Connect a QuickBooks sandbox company from Companies to synchronize its Chart of Accounts.</p><Link className="co-btn co-btn-sm" href="/companies">Manage connections</Link></section> : null}
      <section className="workspace-card"><h2>Reporting setup & account mapping</h2><p>Use the shared Management P&amp;L hierarchy and map each Company’s accounts individually or in bulk. Report totals are not calculated yet.</p><Link className="co-btn co-btn-sm" href="/reporting">Open reporting setup</Link></section>
    </div>
    <p className="workspace-notice"><strong>Chart of Accounts synchronization is available.</strong> Transaction-level financial reporting, financial statements, and Management P&amp;L calculations are not yet enabled. No financial figures are estimated.</p>
  </main>;
}