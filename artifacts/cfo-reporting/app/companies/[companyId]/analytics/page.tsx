import { notFound, redirect } from "next/navigation";
import { UserButton } from "@clerk/nextjs";
import { AccessError, requireTenant } from "@/lib/tenant";
import { getAnalyticsView } from "@/lib/analytics/service";
import Analytics from "@/components/analytics";
export const dynamic = "force-dynamic";
export default async function AnalyticsPage({ params }: { params: Promise<{ companyId: string }> }) {
  const { companyId } = await params;
  try { return <Analytics initial={await getAnalyticsView(await requireTenant(), companyId)} />; }
  catch (error) {
    if (!(error instanceof AccessError)) throw error;
    if (error.status === 401) redirect("/sign-in");
    if (error.status === 404) notFound();
    return <main className="co-body"><h1>Firm access required</h1><p>{error.message}</p><UserButton /></main>;
  }
}
