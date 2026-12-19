import { notFound, redirect } from "next/navigation";
import { UserButton } from "@clerk/nextjs";
import { AccessError, requireTenant } from "@/lib/tenant";
import { getMonthlyView } from "@/lib/financial/monthly-server";
import { completedMonth } from "@/lib/financial/periods";
import FinancialStatements from "@/components/financial-statements";
import { AccountingError } from "@/lib/accounting/errors";
import type { MonthlyBasis, MonthlyStatementType } from "@/lib/financial/monthly-types";
export const dynamic = "force-dynamic";

type Raw = string | string[] | undefined;
const one = (v: Raw) => (Array.isArray(v) ? v[0] : v);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function FinancialStatementsPage({ params, searchParams }: {
  params: Promise<{ companyId: string }>;
  searchParams: Promise<{ month?: Raw; basis?: Raw; type?: Raw; snapshotId?: Raw }>;
}) {
  const { companyId } = await params;
  const sp = await searchParams;
  const m = one(sp.month), b = one(sp.basis), t = one(sp.type), s = one(sp.snapshotId);
  const month = m && /^(?:19|20|21)\d{2}-(0[1-9]|1[0-2])$/.test(m) ? m : completedMonth();
  const basis: MonthlyBasis = b === "Cash" ? "Cash" : "Accrual";
  const type: MonthlyStatementType = t === "BALANCE_SHEET" ? "BALANCE_SHEET" : "PROFIT_AND_LOSS";
  const snapshotId = s && UUID.test(s) ? s : undefined;
  try {
    const view = await getMonthlyView(await requireTenant(), companyId, { month, basis, type, snapshotId });
    return <FinancialStatements key={`${companyId}:${month}:${basis}:${type}`} initialView={view} />;
  } catch (error) {
    if (error instanceof AccountingError) return <main className="co-body"><h1>Financial statements unavailable</h1><p>{error.message}</p></main>;
    if (!(error instanceof AccessError)) throw error;
    if (error.status === 401) redirect("/sign-in");
    if (error.status === 404) notFound();
    return <main className="co-body"><h1>Firm access required</h1><p>{error.message}</p><UserButton /></main>;
  }
}
