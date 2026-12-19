import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { UserButton } from "@clerk/nextjs";
import { AccessError } from "@/lib/access";
import { requireViewer } from "@/lib/portal/access";
import { firmLogoUrl, viewerCompanies } from "@/lib/portal/service";
export const dynamic = "force-dynamic";

export default async function PortalHome() {
  let viewer;
  try { viewer = await requireViewer(); }
  catch (error) {
    if (!(error instanceof AccessError)) throw error;
    if (error.status === 401) redirect("/sign-in");
    if (error.status === 404) notFound();
    return <main className="pt-main"><h1>No access yet</h1><p>{error.message}</p><UserButton /></main>;
  }
  const companies = await viewerCompanies(viewer);
  if (viewer.kind === "client" && companies.length === 1) redirect(`/portal/${companies[0]!.id}`);
  const logo = firmLogoUrl();
  return <main className="pt-main">
    <header className="pt-top">{logo ? <img src={logo} alt="" className="pt-logo" /> : <span className="pt-brand">Client dashboard</span>}<UserButton /></header>
    <h1 className="pt-h1">Choose a company</h1>
    <div className="pt-list">{companies.map(c => <Link key={c.id} className="pt-card pt-link" href={`/portal/${c.id}`}>{c.name}<span aria-hidden="true">→</span></Link>)}</div>
    {!companies.length ? <p>No companies are shared with you yet.</p> : null}
  </main>;
}
