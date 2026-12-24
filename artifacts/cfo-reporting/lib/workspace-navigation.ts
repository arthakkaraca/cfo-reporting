export type WorkspaceKey = "accounting" | "reporting" | "analytics";
export type CompanyFeature = "accounts" | "reporting" | "management-pl" | "financial-statements" | "report-packs" | "fpa" | "analytics" | "bookkeeping";

export const storageKey = (scope: string) => `cfo-reporting:company:${scope}`;

export function featureHrefFor(feature: CompanyFeature, companyId?: string | null) {
  return companyId ? `/companies/${encodeURIComponent(companyId)}/${feature}` : `/${feature}`;
}

export function companyFeatureFor(path: string): CompanyFeature | null {
  const match = /^(?:\/companies\/[^/]+)?\/(accounts|reporting|management-pl|financial-statements|report-packs|fpa|analytics|bookkeeping)\/?$/.exec(path);
  return match ? match[1] as CompanyFeature : null;
}

export function workspaceForPath(path: string): WorkspaceKey | null {
  const overview = /^\/workspaces\/(accounting|reporting|analytics)\/?$/.exec(path);
  if (overview) return overview[1] as WorkspaceKey;
  const feature = companyFeatureFor(path);
  if (feature === "management-pl" || feature === "reporting" || feature === "financial-statements" || feature === "report-packs" || feature === "fpa") return "reporting";
  if (feature === "analytics") return "analytics";
  if (feature === "accounts" || feature === "bookkeeping" || path === "/companies" || path.startsWith("/companies/")) return "accounting";
  return null;
}

// Company selection is navigation metadata only. Callers must validate the ID
// against the server-supplied tenant company list before constructing a URL.
export function companyDestination(path: string, id: string | null, search: string): string | null {
  const feature = companyFeatureFor(path);
  const onCompanyRoute = /^\/companies\/[^/]+/.test(path);
  if (!feature && !onCompanyRoute) return null;
  const query = new URLSearchParams(search), keep = new URLSearchParams();
  if (feature === "management-pl") {
    const month = query.get("month");
    if (month && /^\d{4}-(0[1-9]|1[0-2])$/.test(month)) keep.set("month", month);
  } else if (feature === "financial-statements") {
    const month = query.get("month"), basis = query.get("basis"), type = query.get("type");
    if (month && /^\d{4}-(0[1-9]|1[0-2])$/.test(month)) keep.set("month", month);
    if (basis === "Cash" || basis === "Accrual") keep.set("basis", basis);
    if (type === "PROFIT_AND_LOSS" || type === "BALANCE_SHEET") keep.set("type", type);
  } else if (feature === "accounts" || feature === "reporting") {
    const statement = query.get("reportType");
    if (statement === "PROFIT_AND_LOSS" || statement === "BALANCE_SHEET") keep.set("reportType", statement);
  }
  const destination = feature ? featureHrefFor(feature, id) : id ? `/companies/${encodeURIComponent(id)}` : "/companies";
  return `${destination}${keep.size ? `?${keep}` : ""}`;
}
