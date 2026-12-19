"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
export default function CompanySyncButton({ companyId, connected, compact = false, label = "Sync with QuickBooks" }: { companyId: string; connected: boolean; compact?: boolean; label?: string }) {
  const router = useRouter(), [busy, setBusy] = useState(false), [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  async function sync() {
    setBusy(true); setMessage(null);
    try {
      const response = await fetch(`/api/companies/${companyId}/accounts/sync`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}", credentials: "same-origin" });
      const data = await response.json();
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "Account sync could not be completed.");
      setMessage({ error: false, text: `Chart of Accounts synchronized: ${data.run.recordsRetrieved} accounts retrieved.` });
    } catch (error) { setMessage({ error: true, text: error instanceof Error ? error.message : "Account sync could not be completed." }); }
    finally { setBusy(false); router.refresh(); }
  }
  return <div><button type="button" className={compact ? "co-btn co-btn-sm" : "co-btn"} data-testid={`button-sync-accounts-${companyId}`} disabled={!connected || busy} onClick={sync}>{busy ? "Synchronizing accounts…" : label}</button>
    {!connected && !compact ? <p className="co-copy">Connect or reconnect QuickBooks before syncing.</p> : null}
    {message ? <p className="co-notice" role={message.error ? "alert" : "status"}>{message.text}</p> : null}
  </div>;
}