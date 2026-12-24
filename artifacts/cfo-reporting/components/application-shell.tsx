"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { UserButton } from "@clerk/nextjs";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { WorkspaceContext, featureHrefFor, storageKey, type WorkspaceKey } from "./workspace-context";
import { companyDestination, companyFeatureFor, workspaceForPath, type CompanyFeature } from "@/lib/workspace-navigation";
import "./application-shell.css";
import "./workspace-overview.css";

const TITLES: Record<WorkspaceKey, string> = { accounting: "Accounting", reporting: "Reporting", analytics: "Analytics" };

export default function ApplicationShell({ organizationName, companies, selectionScope, children }: {
  organizationName: string; companies: { id: string; name: string }[]; selectionScope: string; children: ReactNode;
}) {
  const path = usePathname(), router = useRouter();
  const urlId = /^\/companies\/([^/]+)/.exec(path)?.[1];
  const onCompanyRoute = !!urlId;
  const [stored, setStored] = useState<string | null>(null);
  const valid = useCallback((id: string | null | undefined) => (id ? companies.find((c) => c.id === id) ?? null : null), [companies]);

  // Restore after mount (hydration-safe), scoped per tenant, validated against server companies.
  useEffect(() => {
    let id: string | null = null;
    try { id = window.localStorage.getItem(storageKey(selectionScope)); } catch {}
    setStored(valid(id) ? id : null);
  }, [selectionScope, valid]);

  const urlCompany = valid(urlId);
  // URL is authoritative on company routes; an invalid URL id never falls back to stored.
  const selectedCompany = onCompanyRoute ? urlCompany : valid(stored);

  const persist = useCallback((id: string | null) => {
    setStored(id);
    try { if (id) window.localStorage.setItem(storageKey(selectionScope), id); else window.localStorage.removeItem(storageKey(selectionScope)); } catch {}
  }, [selectionScope]);

  useEffect(() => { if (urlCompany) persist(urlCompany.id); }, [urlCompany, persist]);

  const workspace = workspaceForPath(path) ?? (path.startsWith("/financial-statements/") ? "reporting" : null);
  const feature = companyFeatureFor(path);
  const isLanding = path === "/workspaces" || path.startsWith("/workspaces/");

  const featureHref = useCallback((f: CompanyFeature) => featureHrefFor(f, selectedCompany?.id), [selectedCompany]);
  const selectCompany = useCallback((id: string | null) => {
    if (id && !valid(id)) return;
    persist(id);
    const destination = companyDestination(path, id, window.location.search);
    if (destination) {
      // Clearing moves from company-scoped data to a picker. A fresh document
      // discards cached client state belonging to the previously viewed company.
      if (!id) window.location.assign(destination);
      else router.push(destination);
    }
  }, [persist, valid, path, router]);

  const ctx = useMemo(() => ({ companies, selectedCompany, selectCompany, featureHref, workspace }), [companies, selectedCompany, selectCompany, featureHref, workspace]);

  const link = (k: string, label: string, href: string, active: boolean) =>
    <Link key={k} href={href} className={`nav-current${active ? " is-active" : ""}`} aria-current={active ? "page" : undefined}>{label}</Link>;
  const companiesActive = path === "/companies" || (onCompanyRoute && !feature);

  return <WorkspaceContext.Provider value={ctx}>
    <div className="app-shell workspace-shell">
      <aside className="sidebar">
        <Link href="/workspaces" className="brand workspace-brand" data-testid="link-brand-home">
          <span className="brand-mark" aria-hidden="true">C</span>
          <span><span className="brand-name">CFO Reporting</span><span className="brand-caption">{workspace ? TITLES[workspace] : "Finance workspace"}</span></span>
        </Link>
        <Link href="/workspaces" className="workspace-switch" data-testid="link-switch-workspace" aria-current={path === "/workspaces" ? "page" : undefined}>Switch workspace</Link>
        <nav className="workspace-nav" aria-label="Workspace navigation">
          {link("overview", workspace ? `${TITLES[workspace]} overview` : "All workspaces", workspace ? `/workspaces/${workspace}` : "/workspaces", path.startsWith("/workspaces/") || path === "/workspaces")}
          {workspace === "accounting" && <>
            {link("companies", "Companies", "/companies", companiesActive)}
            {link("accounts", "Chart of Accounts", featureHref("accounts"), feature === "accounts")}
            {link("bookkeeping", "Bookkeeping: Bank & Cards", featureHref("bookkeeping"), feature === "bookkeeping")}
          </>}
          {workspace === "reporting" && <>
            {link("report-packs", "Report Packs (Google Sheets)", featureHref("report-packs"), feature === "report-packs")}
            {link("management-pl", "Management P&L", featureHref("management-pl"), feature === "management-pl")}
            {link("reporting", "Reporting Setup / Account Mapping", featureHref("reporting"), feature === "reporting")}
            {link("financial-statements", "Financial Statements", featureHref("financial-statements"), feature === "financial-statements" || path.startsWith("/financial-statements/"))}
            {link("fpa", "FP&A: Budget, Forecast & Scenarios", featureHref("fpa"), feature === "fpa")}
          </>}
          {workspace === "analytics" && link("analytics", "Executive analytics", featureHref("analytics"), feature === "analytics")}
          {!workspace && path === "/dashboard" && <>
            {link("dashboard", "Dashboard", "/dashboard", path === "/dashboard")}
            {link("companies", "Companies", "/companies", false)}
          </>}
        </nav>
        <label className="workspace-company-select">Company
          <select aria-label="Choose Company" value={selectedCompany?.id ?? ""} onChange={(e) => selectCompany(e.target.value || null)}>
            <option value="">Choose a company</option>
            {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <div className="sidebar-bottom"><div className="connection-card"><div className="connection-heading">{workspace ? TITLES[workspace] : "Workspaces"}</div><p className="connection-copy">Your selected company follows you between Accounting, Reporting and Analytics.</p></div></div>
      </aside>
      <div className="main-area">
        <header className="topbar">
          <div className="breadcrumbs"><Link href="/workspaces" style={{ color: "inherit", textDecoration: "none" }}>{organizationName}</Link><strong>{selectedCompany?.name ?? (workspace ? TITLES[workspace] : isLanding ? "Workspaces" : "Dashboard")}</strong></div>
          <div className="topbar-right"><UserButton /></div>
        </header>
        <div className="workspace-content">{children}</div>
      </div>
    </div>
  </WorkspaceContext.Provider>;
}
