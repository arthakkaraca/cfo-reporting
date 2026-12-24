"use client";
import { Suspense } from "react";
import Link from "next/link";
import ReportingCompanySelector from "./reporting-company-selector";
import { useWorkspace, type WorkspaceKey } from "./workspace-context";
import "./workspace-overview.css";

const SOON: string[] = []; // Cash flow (Report Packs) and budget vs variance (FP&A) have shipped.

export function WorkspaceLanding() {
  const { selectedCompany } = useWorkspace();
  const cards = [
    { key: "accounting", title: "Accounting", text: "Companies, QuickBooks synchronization, the chart of accounts, and bank and card bookkeeping." },
    { key: "reporting", title: "Reporting", text: "Map accounts to reporting lines and review the Management P&L for each company." },
    { key: "analytics", title: "Analytics", text: "Health score, alerts, 24-month trends and ratios, revenue and expense drill-downs, and benchmarks for each client." },
  ];
  return <div className="wo-page">
    <p className="wo-eyebrow">CFO workspace</p>
    <h1 className="wo-title">Where would you like to work?</h1>
    <p className="wo-lede">{selectedCompany ? <>Working on <strong>{selectedCompany.name}</strong>. Your company stays selected as you move between workspaces.</> : "Choose a workspace. Select a company from the sidebar to carry it across."}</p>
    <div className="wo-grid wo-grid-3">
      {cards.map((c, i) => <Link key={c.key} href={`/workspaces/${c.key}`} className="wo-card" data-testid={`card-workspace-${c.key}`}>
        <span className="wo-num">0{i + 1}</span>
        <h2>{c.title}</h2><p>{c.text}</p>
        <span className="wo-open">Open {c.title} <span aria-hidden="true">&rarr;</span></span>
      </Link>)}
    </div>
  </div>;
}

export function WorkspaceOverview({ workspace }: { workspace: WorkspaceKey }) {
  const { selectedCompany, featureHref } = useWorkspace();
  const co = selectedCompany ? <strong>{selectedCompany.name}</strong> : "no company selected";
  if (workspace === "accounting") return <div className="wo-page">
    <p className="wo-eyebrow">Accounting</p><h1 className="wo-title">Accounting workspace</h1>
    <p className="wo-lede">Currently: {co}.</p>
    <div className="wo-grid">
      <Link href="/companies" className="wo-card" data-testid="link-accounting-companies"><h2>Companies</h2><p>Connect QuickBooks and synchronize each company from its detail page. Review connection status and last sync.</p><span className="wo-open">Open Companies <span aria-hidden="true">&rarr;</span></span></Link>
      <Link href={featureHref("accounts")} className="wo-card" data-testid="link-accounting-accounts"><h2>Chart of Accounts</h2><p>Accounts synchronized from QuickBooks, ready to be organized for reporting.{selectedCompany ? "" : " Select a company to open its chart."}</p><span className="wo-open">Open Chart of Accounts <span aria-hidden="true">&rarr;</span></span></Link>
      <Link href={featureHref("bookkeeping")} className="wo-card" data-testid="link-accounting-bookkeeping"><h2>Bookkeeping: Bank &amp; Cards</h2><p>Review what the bank and card feeds left uncategorized: suggestions from the client&apos;s history, transfers, invoice and bill matches, and AI. Nothing posts until you approve it.</p><span className="wo-open">Open Bookkeeping <span aria-hidden="true">&rarr;</span></span></Link>
    </div>
  </div>;
  if (workspace === "reporting") return <div className="wo-page">
    <p className="wo-eyebrow">Reporting</p><h1 className="wo-title">Reporting workspace</h1>
    <p className="wo-lede">Currently: {co}.</p>
    <div className="wo-grid">
      <Link href={featureHref("report-packs")} className="wo-card" data-testid="link-reporting-packs"><h2>Report Packs</h2><p>Generate a month&apos;s KPI, P&amp;L, Balance Sheet, Cash Flow and aging reports as a Google Sheet.</p><span className="wo-open">Open Report Packs <span aria-hidden="true">&rarr;</span></span></Link>
      <Link href={featureHref("fpa")} className="wo-card" data-testid="link-reporting-fpa"><h2>FP&amp;A</h2><p>Budget vs actual, a rolling 12-month forecast and base, upside and downside scenarios with cash runway.</p><span className="wo-open">Open FP&amp;A <span aria-hidden="true">&rarr;</span></span></Link>
      <Link href={featureHref("management-pl")} className="wo-card" data-testid="link-reporting-pl"><h2>Management P&amp;L</h2><p>Profit and loss by reporting line for a chosen month.</p><span className="wo-open">Open Management P&amp;L <span aria-hidden="true">&rarr;</span></span></Link>
      <Link href={featureHref("financial-statements")} className="wo-card" data-testid="link-reporting-statements"><h2>Financial Statements</h2><p>Monthly Profit and Loss and Balance Sheet from saved QuickBooks snapshots, cash or accrual, with reconciliation checks.</p><span className="wo-open">Open Financial Statements <span aria-hidden="true">&rarr;</span></span></Link>
      <Link href={featureHref("reporting")} className="wo-card" data-testid="link-reporting-setup"><h2>Reporting Setup / Account Mapping</h2><p>Map chart of accounts entries to reporting lines.</p><span className="wo-open">Open Setup <span aria-hidden="true">&rarr;</span></span></Link>
    </div>
    <Suspense fallback={<div className="rcs-panel rcs-skeleton" aria-hidden="true" />}><ReportingCompanySelector /></Suspense>
    {SOON.length ? <><h3 className="wo-sub">On the roadmap</h3>
    <ul className="wo-soon">{SOON.map((s) => <li key={s}><span>{s}</span><em>Coming Soon</em></li>)}</ul></> : null}
  </div>;
  return <div className="wo-page">
    <p className="wo-eyebrow">Analytics</p><h1 className="wo-title">Analytics workspace</h1>
    <p className="wo-lede">Currently: {co}.</p>
    <div className="wo-grid">
      <Link href={featureHref("analytics")} className="wo-card" data-testid="link-analytics-exec"><h2>Executive analytics</h2><p>Health score and alerts, 24-month trends and ratios, revenue and expense drill-downs by account, customer, product and vendor, and industry benchmarks.</p><span className="wo-open">Open analytics <span aria-hidden="true">&rarr;</span></span></Link>
      <Link href={featureHref("fpa")} className="wo-card" data-testid="link-analytics-fpa"><h2>Forecasting &amp; scenarios</h2><p>Budget vs actual, account-level forecasts, scenarios and projected cash flow (FP&amp;A).</p><span className="wo-open">Open FP&amp;A <span aria-hidden="true">&rarr;</span></span></Link>
    </div>
  </div>;
}
