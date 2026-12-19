export type ReportingCompanySelection =
  | { mode: "explicit"; companyIds: string[] }
  | { mode: "all" };

export function selectedReportingCompanyIds(selection: ReportingCompanySelection, authorizedIds: readonly string[]): string[] {
  const authorized = new Set(authorizedIds);
  return selection.mode === "all"
    ? [...authorized]
    : [...new Set(selection.companyIds)].filter(id => authorized.has(id));
}

// URLs describe a selection, never authorize access. Authorization remains in
// the server's Clerk-verified tenant and company/report services.
export function parseReportingSelection(search: URLSearchParams, authorizedIds: readonly string[]): ReportingCompanySelection | null {
  const modes = search.getAll("companies"), ids = search.getAll("company");
  if (modes.length === 0 && ids.length === 0) return null;
  if (modes.length === 1 && modes[0] === "all" && ids.length === 0) return { mode: "all" };
  if (modes.length > 0) return { mode: "explicit", companyIds: [] };
  return { mode: "explicit", companyIds: selectedReportingCompanyIds({ mode: "explicit", companyIds: ids }, authorizedIds) };
}

export function reportingSelectionQuery(selection: ReportingCompanySelection): URLSearchParams {
  if (selection.mode === "all") return new URLSearchParams({ companies: "all" });
  const result = new URLSearchParams();
  for (const id of [...new Set(selection.companyIds)].sort()) result.append("company", id);
  if (!result.size) result.set("companies", "none");
  return result;
}
