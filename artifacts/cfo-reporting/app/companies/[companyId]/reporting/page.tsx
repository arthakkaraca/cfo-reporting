import { notFound, redirect } from "next/navigation";
import { UserButton } from "@clerk/nextjs";
import { AccessError, requireTenant } from "@/lib/tenant";
import { getChartData } from "@/lib/accounting/service";
import ChartOfAccounts from "@/components/chart-of-accounts";
export const dynamic = "force-dynamic";
export default async function ReportingPage({ params }: { params: Promise<{ companyId: string }> }) {
  const { companyId } = await params;
  try { return <ChartOfAccounts initialData={await getChartData(await requireTenant(), companyId, "PROFIT_AND_LOSS", true)} reporting />; }
  catch (error) {
    if (!(error instanceof AccessError)) throw error;
    if (error.status === 401) redirect("/sign-in");
    if (error.status === 404) notFound();
    return <main className="co-body"><h1>Firm access required</h1><p>{error.message}</p><UserButton /></main>;
  }
}