import { notFound, redirect } from "next/navigation";
import { UserButton } from "@clerk/nextjs";
import { AccessError, requireTenant } from "@/lib/tenant";
import { getFpaView } from "@/lib/fpa/service";
import Fpa from "@/components/fpa";
export const dynamic = "force-dynamic";
export default async function FpaPage({ params, searchParams }: { params: Promise<{ companyId: string }>; searchParams: Promise<{ year?: string | string[] }> }) {
  const { companyId } = await params;
  const raw = (await searchParams).year, y = Number(Array.isArray(raw) ? raw[0] : raw);
  try { return <Fpa initial={await getFpaView(await requireTenant(), companyId, Number.isInteger(y) && y >= 2000 && y <= 2100 ? y : undefined)} />; }
  catch (error) {
    if (!(error instanceof AccessError)) throw error;
    if (error.status === 401) redirect("/sign-in");
    if (error.status === 404) notFound();
    return <main className="co-body"><h1>Firm access required</h1><p>{error.message}</p><UserButton /></main>;
  }
}
