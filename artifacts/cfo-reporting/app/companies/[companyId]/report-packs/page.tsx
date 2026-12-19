import { notFound, redirect } from "next/navigation";
import { UserButton } from "@clerk/nextjs";
import { AccessError, requireTenant } from "@/lib/tenant";
import { getPackView } from "@/lib/report-packs/service";
import ReportPacks from "@/components/report-packs";
export const dynamic = "force-dynamic";
export default async function ReportPacksPage({ params, searchParams }: {
  params: Promise<{ companyId: string }>; searchParams: Promise<{ google?: string | string[]; reason?: string | string[] }>;
}) {
  const { companyId } = await params;
  const q = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.slice(0, 40);
  try { return <ReportPacks initial={await getPackView(await requireTenant(), companyId)} notice={{ google: one(q.google), reason: one(q.reason) }} />; }
  catch (error) {
    if (!(error instanceof AccessError)) throw error;
    if (error.status === 401) redirect("/sign-in");
    if (error.status === 404) notFound();
    return <main className="co-body"><h1>Firm access required</h1><p>{error.message}</p><UserButton /></main>;
  }
}
