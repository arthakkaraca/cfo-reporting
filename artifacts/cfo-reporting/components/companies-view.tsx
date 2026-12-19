import Link from "next/link";
import { UserButton } from "@clerk/nextjs";
import CompanySyncButton from "./company-sync-button";
import "../app/companies.css";

type Company = {
  id: string;
  name: string;
  status: "connected" | "reconnect_required" | "not_connected";
  connectedAt: string | null;
  lastSuccessfulSyncAt: string | null;
  lastSuccessfulAccountSyncAt?: string | null;
};

type Props = {
  organizationName: string;
  role: "OWNER" | "ADMIN" | "MEMBER";
  companies: Company[];
  notice?: { kind: "success" | "error"; message: string };
};

const LABELS: Record<Company["status"], string> = {
  connected: "Connected",
  reconnect_required: "Reconnect required",
  not_connected: "Not connected",
};

function fmt(value: string | null, fallback: string) {
  if (!value) return fallback;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return fallback;
  return d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
}

export default function CompaniesView({ organizationName, role, companies, notice }: Props) {
  const canManage = role === "OWNER" || role === "ADMIN";

  return (
    <div className="co-page">
      <header className="co-top">
        <Link href="/" className="co-brand">
          <span className="co-mark" aria-hidden="true">C</span>
          CFO Reporting
        </Link>
        <div className="co-actions">
          <span className="co-muted" style={{ fontSize: 11 }}>{organizationName}</span>
          <UserButton />
        </div>
      </header>

      <main className="co-body">
        <section className="co-head">
          <div>
            <div className="co-eyebrow">{organizationName} / Companies</div>
            <h1>Client companies</h1>
            <p className="co-copy">
              Client companies and their data sources. QuickBooks Online is currently available.
              {canManage ? "" : " You have read-only access; ask an owner or admin to manage connections."}
            </p>
          </div>
          {canManage ? (
            <form method="post" action="/api/qbo/connect">
              <button type="submit" className="co-btn" data-testid="button-connect-new-company">Connect new company</button>
            </form>
          ) : null}
        </section>

        {notice ? (
          <div
            className={`co-notice${notice.kind === "error" ? " is-error" : ""}`}
            role={notice.kind === "error" ? "alert" : "status"}
          >
            {notice.message}
          </div>
        ) : null}

        <section className="co-list co-company-list" aria-label="Companies">
          {companies.length === 0 ? (
            <div className="co-empty">
              <strong>No companies yet</strong>
              <p className="co-copy" style={{ margin: "0 auto" }}>
                {canManage
                  ? "Connect a QuickBooks Online company to add it here."
                  : "An owner or admin needs to connect the first company."}
              </p>
            </div>
          ) : (
            <>
              <div className="co-row co-row-head" aria-hidden="true">
                <span>Company</span>
                <span>Status</span>
                <span>Connected</span>
                <span>Last account sync</span>
                <span>Actions</span>
              </div>
              {companies.map((c) => (
                <div className="co-row" key={c.id}>
                  <Link className="co-name workspace-company-link" href={`/companies/${c.id}`}>{c.name}</Link>
                  <span className="co-status">
                    <span className={`co-dot ${c.status}`} aria-hidden="true" />
                    {LABELS[c.status]}
                  </span>
                  <span className="co-company-meta" data-label="Connected">{fmt(c.connectedAt, "Never connected")}</span>
                  <span className="co-muted co-company-meta" data-label="Last account sync">
                    {fmt(c.lastSuccessfulAccountSyncAt ?? null, "No account sync yet")}
                  </span>
                  <div className="co-company-actions">
                    <Link href={`/companies/${c.id}/management-pl`} className="co-btn co-btn-sm co-btn-quiet" data-testid={`link-view-reports-${c.id}`}>View Reports</Link>
                    <Link href={`/companies/${c.id}/accounts`} className="co-btn co-btn-sm co-btn-quiet" data-testid={`link-accounts-${c.id}`}>Chart of Accounts</Link>
                    {canManage ? (
                      <CompanySyncButton companyId={c.id} connected={c.status === "connected"} compact label="Sync accounts" />
                    ) : null}
                    {canManage ? (
                      <form method="post" action="/api/qbo/connect">
                        <input type="hidden" name="companyId" value={c.id} />
                        <button
                          type="submit"
                          data-testid={`button-connect-${c.id}`}
                          className={`co-btn co-btn-sm${c.status === "connected" ? " co-btn-quiet" : ""}`}
                        >
                          {c.status === "not_connected" ? "Connect" : "Reconnect"}
                        </button>
                      </form>
                    ) : null}
                  </div>
                </div>
              ))}
            </>
          )}
        </section>

        <p className="co-note">
          <strong>Account sync only.</strong> Sync accounts imports each company's Chart of Accounts from QuickBooks.
          It is not a transaction or financial sync. View Reports opens the Management P&amp;L, which uses saved
          snapshots. No transaction sync or consolidation is performed, and no figures are estimated.
        </p>
      </main>
    </div>
  );
}
