import { notFound, redirect } from "next/navigation";
import { UserButton } from "@clerk/nextjs";
import { AccessError } from "@/lib/access";
import { requireViewer } from "@/lib/portal/access";
import { getPortalView } from "@/lib/portal/service";
import PortalDashboard from "@/components/portal-dashboard";
export const dynamic = "force-dynamic";

export default async function CompanyPortal({ params, searchParams }: {
  params: Promise<{ companyId: string }>; searchParams: Promise<{ month?: string | string[] }>;
}) {
  const { companyId } = await params;
  const raw = (await searchParams).month;
  const month = typeof raw === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(raw) ? raw : undefined;
  try {
    const viewer = await requireViewer();
    return <PortalDashboard view={await getPortalView(viewer, companyId, month)} />;
  } catch (error) {
    if (!(error instanceof AccessError)) throw error;
    if (error.status === 401) redirect("/sign-in");
    if (error.status === 404) notFound();
    return <main className="pt-main"><h1>No access yet</h1><p>{error.message}</p><UserButton /></main>;
  }
}
