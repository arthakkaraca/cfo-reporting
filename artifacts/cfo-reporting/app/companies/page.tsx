import { redirect } from "next/navigation";
import { UserButton } from "@clerk/nextjs";
import { AccessError, requireTenant } from "@/lib/tenant";
import { listCompanies } from "@/lib/companies";
import CompaniesView from "@/components/companies-view";

export const dynamic = "force-dynamic";

const messages: Record<string, string> = {
  configuration: "QuickBooks connection settings are incomplete.",
  encryption: "Secure token storage needs its encryption key before you can connect QuickBooks.",
  state: "This authorization attempt expired or could not be verified. Start a fresh connection.",
  denied: "QuickBooks authorization was cancelled.",
  callback: "QuickBooks returned an incomplete authorization response.",
  token_exchange: "QuickBooks could not finish authorization. Please try again.",
  company_lookup: "QuickBooks authorized access, but the company profile could not be loaded.",
  company_conflict: "This QuickBooks company is already linked elsewhere, or does not match the company you chose. Connect it as a new company if appropriate.",
  authorization: "QuickBooks authorization could not be completed. Please try again.",
};

export default async function CompaniesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  let tenant;
  try { tenant = await requireTenant(); } catch (error) {
    if (!(error instanceof AccessError)) throw error;
    if (error.status === 401) redirect("/sign-in");
    return <main className="page-content"><h1>Firm access required</h1><p>{error.message}</p><p>New accounts are not automatically added to this firm.</p><UserButton /></main>;
  }
  const companies = await listCompanies(tenant);
  const params = await searchParams;
  const notice = params.qbo === "connected" ? { kind: "success" as const, message: "QuickBooks connected securely. Financial transaction sync is not enabled." } :
    params.qbo === "error" ? { kind: "error" as const, message: messages[typeof params.reason === "string" ? params.reason : "authorization"] ?? messages.authorization! } :
      companies.some((company) => company.refreshUnavailable) ? { kind: "error" as const, message: "Some QuickBooks connections could not refresh. Try again later; saved connections have not been removed." } : undefined;
  return <CompaniesView organizationName={tenant.organizationName} role={tenant.role} companies={companies} notice={notice} />;
}