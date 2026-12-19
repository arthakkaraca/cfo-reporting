import { notFound, redirect } from "next/navigation";
import { UserButton } from "@clerk/nextjs";
import { AccessError, requireTenant } from "@/lib/tenant";
import { getChartData } from "@/lib/accounting/service";
import ChartOfAccounts from "@/components/chart-of-accounts";

export const dynamic = "force-dynamic";

export default async function AccountsPage({ params }: { params: Promise<{ companyId: string }> }) {
  const { companyId } = await params;
  let data;
  try {
    const tenant = await requireTenant();
    data = await getChartData(tenant, companyId);
  } catch (error) {
    if (!(error instanceof AccessError)) throw error;
    if (error.status === 401) redirect("/sign-in");
    if (error.status === 404) notFound();
    return <main className="page-content"><h1>Firm access required</h1><p>{error.message}</p><UserButton /></main>;
  }
  if (!data) notFound();
  return <ChartOfAccounts initialData={data} />;
}
