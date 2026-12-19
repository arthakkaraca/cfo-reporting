"use client";
import { createContext, useContext } from "react";
import type { CompanyFeature, WorkspaceKey } from "@/lib/workspace-navigation";
export { featureHrefFor, storageKey, type WorkspaceKey } from "@/lib/workspace-navigation";

export type WorkspaceCompany = { id: string; name: string };
export type WorkspaceContextValue = {
  companies: WorkspaceCompany[];
  /** Validated against server companies; null if none/invalid. */
  selectedCompany: WorkspaceCompany | null;
  selectCompany: (id: string | null) => void;
  /** Link into a feature, using the selected company when available. */
  featureHref: (feature: CompanyFeature) => string;
  workspace: WorkspaceKey | null;
};

export const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

export function useWorkspace(): WorkspaceContextValue {
  const v = useContext(WorkspaceContext);
  if (!v) throw new Error("useWorkspace must be used inside ApplicationShell");
  return v;
}

