// Shared (server + browser) shapes for the client dashboard. No server-only imports.
import type { Kpi } from "../report-packs/kpis";
import type { SheetTab } from "../report-packs/layout";
import type { FpaPayload } from "../fpa/output";

export type TrendPoint = {
  month: string; label: string;
  revenue: number | null; grossProfit: number | null; netIncome: number | null;
  cash: number | null; ar: number | null; ap: number | null;
};
/** Everything a client sees for one published month: frozen at generation time. */
export type DashboardPayload = {
  version: 1; companyName: string; month: string; monthLabel: string; basis: "Cash" | "Accrual"; currency: string; generatedAt: string;
  kpis: Kpi[]; trend: TrendPoint[]; tabs: SheetTab[];
};
export type PortalView = {
  firmName: string; logoUrl: string | null; company: { id: string; name: string };
  preview: boolean; months: { month: string; label: string }[];
  selected: { month: string; commentary: string | null; publishedAt: string; payload: DashboardPayload } | null;
  plan: { payload: FpaPayload; commentary: string | null; publishedAt: string } | null;
};
export type ClientAccessRow = { id: string; email: string; status: "invited" | "active" | "revoked"; invitedAt: string; acceptedAt: string | null };
