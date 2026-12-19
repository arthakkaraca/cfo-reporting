import Link from "next/link";
import { notFound } from "next/navigation";
import { AccessError, requireTenant } from "@/lib/tenant";
import { getChartData } from "@/lib/accounting/service";
import CompanySyncButton from "@/components/company-sync-button";
export const dynamic = "force-dynamic";
export default async function CompanyPage({ params }: { params: Promise<{ companyId: string }> }) {
  const { companyId } = await params;
  let data;
  try { data = await getChartData(await requireTenant(), companyId); }
  catch (error) { if (error instanceof AccessError && error.status === 404) notFound(); throw error; }
  return <main className="co-body">
    <div className="co-eyebrow"><Link className="co-link" href="/companies">Companies</Link> / Company</div>
    <section className="co-head"><div><h1>{data.company.name}</h1><p className="co-copy">Company accounts, QuickBooks connection, and reporting mappings.</p></div>
      {data.canManage ? <CompanySyncButton companyId={companyId} connected={data.connectionStatus === "connected"} /> : null}
    </section>
    <div className="workspace-cards">
      <section className="workspace-card"><h2>QuickBooks Online</h2><p>{data.connectionStatus === "connected" ? "Connected" : data.connectionStatus === "reconnect_required" ? "Reconnect required" : "Not connected"}</p>
        {data.canManage ? <form action="/api/qbo/connect" method="post"><input type="hidden" name="companyId" value={companyId} /><button className="co-btn co-btn-sm co-btn-quiet">{data.connectionStatus === "not_connected" ? "Connect QuickBooks" : "Reconnect QuickBooks"}</button></form> : null}
      </section>
      <section className="workspace-card"><h2>Chart of Accounts</h2><p>{data.accounts.length} retained accounts. Last successful account sync: {data.latestSuccessfulSyncAt ? new Date(data.latestSuccessfulSyncAt).toLocaleString("en-US", { timeZone: "UTC" }) + " UTC" : "Never"}.</p>
        <Link className="co-btn co-btn-sm" href={`/companies/${companyId}/accounts`}>Open Chart of Accounts</Link></section>
      <section className="workspace-card"><h2>Reporting setup & account mapping</h2><p>{data.template.name}. {data.summary.unmappedAccounts} unmapped P&L-relevant accounts. Templates are shared within the firm; mappings belong to this Company.</p>
        <Link className="co-btn co-btn-sm" href={`/companies/${companyId}/reporting`}>Open account mapping</Link></section>
    </div>
    {data.latestRun?.status === "failed" ? <p className="co-notice is-error" role="alert">{data.latestRun.errorMessage}</p> : null}
    <p className="workspace-notice">Transaction-level financial reporting and financial statements are not yet enabled.</p>
  </main>;
}