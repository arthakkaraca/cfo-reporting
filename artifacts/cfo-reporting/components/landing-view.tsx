import Link from "next/link";
import "../app/companies.css";

const points = [
  { t: "One workspace", d: "Your firm's clients live together, with owners, admins and read-only members." },
  { t: "Direct QuickBooks links", d: "Authorize each client's QuickBooks Online company and see its connection status." },
  { t: "Honest about data", d: "Transaction sync is not enabled yet. Nothing is estimated or shown as a placeholder figure." },
];

export default function LandingView() {
  return (
    <div className="co-page">
      <header className="co-top">
        <Link href="/" className="co-brand">
          <span className="co-mark" aria-hidden="true">C</span>
          CFO Reporting
        </Link>
        <div className="co-actions">
          <Link href="/sign-in" className="co-link">Sign in</Link>
          <Link href="/sign-up" className="co-btn co-btn-sm">Create account</Link>
        </div>
      </header>

      <main>
        <section className="co-hero">
          <div className="co-eyebrow">For accounting firms</div>
          <h1>Clarity starts here.</h1>
          <p className="co-copy">
            A finance workspace for managing your clients' QuickBooks Online connections in one place.
            Chart of Accounts sync is available; transaction sync is not.
          </p>
          <div className="co-cta">
            <Link href="/sign-up" className="co-btn">Get started</Link>
            <Link href="/sign-in" className="co-btn co-btn-quiet">Sign in</Link>
          </div>
        </section>

        <section className="co-points" aria-label="Overview">
          {points.map((p) => (
            <div className="co-point" key={p.t}>
              <h2>{p.t}</h2>
              <p>{p.d}</p>
            </div>
          ))}
        </section>

        <div className="co-foot">
          <p className="co-note">
            <strong>No figures are being estimated.</strong> This product retrieves company information
            and Chart of Accounts; it does not sync financial transactions.
          </p>
        </div>
      </main>
    </div>
  );
}
