import { notFound, redirect } from "next/navigation";
import { UserButton } from "@clerk/nextjs";
import { AccessError, requireTenant } from "@/lib/tenant";
import { getFinancialView } from "@/lib/financial/service";
import ManagementPL from "@/components/management-pl";
import { AccountingError } from "@/lib/accounting/errors";
export const dynamic = "force-dynamic";
export default async function ManagementPLPage({ params, searchParams }: {
  params: Promise<{ companyId: string }>; searchParams: Promise<{ month?: string | string[] }>;
}) {
  const { companyId } = await params;
  const raw = (await searchParams).month;
  const m = Array.isArray(raw) ? raw[0] : raw;
  const month = m && /^\d{4}-(0[1-9]|1[0-2])$/.test(m) ? m : undefined;
  try { return <ManagementPL initialData={await getFinancialView(await requireTenant(), companyId, month)} />; }
  catch (error) {
    if (error instanceof AccountingError) return <main className="co-body"><h1>Management P&amp;L unavailable</h1><p>{error.message}</p></main>;
    if (!(error instanceof AccessError)) throw error;
    if (error.status === 401) redirect("/sign-in");
    if (error.status === 404) notFound();
    return <main className="co-body"><h1>Firm access required</h1><p>{error.message}</p><UserButton /></main>;
  }
}
