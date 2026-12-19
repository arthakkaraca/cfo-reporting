"use client";
import { useMemo, useTransition } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useWorkspace } from "./workspace-context";
import {
  parseReportingSelection,
  reportingSelectionQuery,
  selectedReportingCompanyIds,
  type ReportingCompanySelection,
} from "@/lib/reporting-company-selection";
import "./reporting-company-selector.css";

type Mode = "one" | "multiple" | "all";

export default function ReportingCompanySelector() {
  const { companies, selectedCompany } = useWorkspace();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const pathname = usePathname();
  const search = useSearchParams();
  const authorizedIds = useMemo(() => companies.map((c) => c.id), [companies]);
  const searchKey = search.toString();

  const selection: ReportingCompanySelection = useMemo(() => {
    const parsed = parseReportingSelection(new URLSearchParams(searchKey), authorizedIds);
    if (parsed) return parsed;
    return { mode: "explicit", companyIds: selectedCompany ? [selectedCompany.id] : [] };
  }, [searchKey, authorizedIds, selectedCompany]);

  const ids = selectedReportingCompanyIds(selection, authorizedIds);
  const selected = companies.filter((c) => ids.includes(c.id));
  const hasExplicitMultiple = selection.mode === "explicit" && ids.length > 1;
  const mode: Mode = selection.mode === "all" ? "all"
    : hasExplicitMultiple || search.get("selectionMode") === "multiple" ? "multiple" : "one";

  function commit(next: ReportingCompanySelection, nextMode: Mode = mode) {
    const params = new URLSearchParams(searchKey);
    params.delete("company");
    params.delete("companies");
    params.delete("selectionMode");
    if (nextMode === "multiple") params.set("selectionMode", "multiple");
    const safe = next.mode === "all" ? next : { ...next, companyIds: selectedReportingCompanyIds(next, authorizedIds) };
    reportingSelectionQuery(safe).forEach((v, k) => params.append(k, v));
    const qs = params.toString();
    startTransition(() => router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false }));
  }

  function setMode(m: Mode) {
    if (m === "all") return commit({ mode: "all" }, "all");
    if (m === "one") return commit({ mode: "explicit", companyIds: ids.slice(0, 1) }, "one");
    commit({ mode: "explicit", companyIds: ids }, "multiple");
  }

  function toggle(id: string, on: boolean) {
    const next = on ? [...ids, id] : ids.filter((x) => x !== id);
    commit({ mode: "explicit", companyIds: next });
  }

  return (
    <section className="rcs-panel" aria-labelledby="rcs-title" aria-busy={pending} data-testid="panel-reporting-selection">
      <div className="rcs-head">
        <h2 id="rcs-title">Report companies</h2>
        <span className="rcs-count" data-testid="text-selected-company-count">
          {ids.length} of {companies.length} selected
        </span>
      </div>
      <p className="rcs-copy">
        Individual company reports. No consolidation in Phase 1: each company opens its own Management P&amp;L and
        Account Mapping, and nothing is combined. This choice does not change the sidebar company.
      </p>

      {companies.length === 0 ? (
        <p className="rcs-empty" data-testid="text-reporting-no-companies">No companies are available yet. Connect a company from Companies to report on it.</p>
      ) : (
        <>
          <div className="rcs-modes" role="group" aria-label="Report company selection mode">
            <button type="button" disabled={pending} aria-pressed={mode === "one"} onClick={() => setMode("one")} data-testid="button-reporting-mode-one">One company</button>
            <button type="button" disabled={pending} aria-pressed={mode === "multiple"} onClick={() => setMode("multiple")} data-testid="button-reporting-mode-multiple">Multiple companies</button>
            <button type="button" disabled={pending} aria-pressed={mode === "all"} onClick={() => setMode("all")} data-testid="button-reporting-mode-all">All companies</button>
          </div>

          {mode === "one" ? (
            <div>
              <select
                className="rcs-select"
                aria-label="Report company"
                data-testid="select-reporting-company"
                value={ids[0] ?? ""}
                disabled={pending}
                onChange={(e) => commit({ mode: "explicit", companyIds: e.target.value ? [e.target.value] : [] })}
              >
                <option value="">Choose a company</option>
                {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
          ) : mode === "multiple" ? (
            <ul className="rcs-list" aria-label="Report companies">
              {companies.map((c) => (
                <li key={c.id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={ids.includes(c.id)}
                      disabled={pending}
                      onChange={(e) => toggle(c.id, e.target.checked)}
                      aria-label={`Include ${c.name} in reports`}
                      data-testid={`checkbox-reporting-company-${c.id}`}
                    />
                    {c.name}
                  </label>
                </li>
              ))}
            </ul>
          ) : null}

          {selected.length === 0 ? (
            <p className="rcs-empty" data-testid="text-reporting-empty-selection">No companies selected. Choose at least one company to open its reports.</p>
          ) : (
            <ul className="rcs-reports" aria-label="Individual company reports">
              {selected.map((c) => (
                <li key={c.id} data-testid={`row-reporting-company-${c.id}`}>
                  <strong>{c.name}</strong>
                  <span className="rcs-links">
                    <Link href={`/companies/${c.id}/management-pl`} data-testid={`link-reporting-pl-${c.id}`} aria-label={`Management P&L for ${c.name}`}>Management P&amp;L</Link>
                    <Link href={`/companies/${c.id}/reporting`} data-testid={`link-reporting-mapping-${c.id}`} aria-label={`Account Mapping for ${c.name}`}>Account Mapping</Link>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
