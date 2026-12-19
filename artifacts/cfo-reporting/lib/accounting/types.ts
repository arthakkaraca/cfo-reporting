import type { ReportType } from "./statement-types";
import type { MappingActivity } from "./mapping-activity";
export type { ReportType } from "./statement-types";
// Browser-safe contract. No realm, credentials or encrypted token fields.
export type AccountView = {
  id: string; qboAccountId: string; name: string; fullyQualifiedName: string | null;
  accountNumber: string | null; accountType: string; accountSubType: string | null;
  active: boolean; sourcePresent: boolean; subAccount: boolean; parentAccountId: string | null;
  classification: string | null; currencyCode: string | null; sourceUpdatedAt: string | null;
  reportLineId: string | null;
};
export type ReportLineView = { id: string; sectionId: string; parentLineId: string | null; name: string; kind: "DETAIL" | "SUBTOTAL" | "CALCULATED"; position: number };
export type ReportSectionView = { id: string; name: string; position: number };
export type SyncRunView = {
  id: string; startedAt: string; finishedAt: string | null; status: "running" | "succeeded" | "failed";
  recordsRetrieved: number; recordsCreated: number; recordsUpdated: number; recordsDeactivated: number;
  errorCode: string | null; errorMessage: string | null;
};
export type ChartData = {
  company: { id: string; name: string }; canManage: boolean;
  connectionStatus: "connected" | "reconnect_required" | "not_connected";
  accounts: AccountView[];
  template: { id: string; name: string; reportType: ReportType; initialized?: boolean; shared: true; sections: ReportSectionView[]; lines: ReportLineView[] };
  summary: { eligibleAccounts: number; unmappedAccounts: number };
  latestSuccessfulSyncAt: string | null; latestRun: SyncRunView | null;
  activity?: MappingActivity | null;
};
export type MappingInput = { accountIds: string[]; reportLineId: string | null; reportType?: ReportType };
export type ReportingInput = (
  | { action: "renameTemplate"; name: string }
  | { action: "addSection"; name: string; position: number }
  | { action: "updateSection"; id: string; name: string; position: number }
  | { action: "addLine"; sectionId: string; name: string; position: number; parentLineId: string | null }
  | { action: "updateLine"; id: string; name: string; position: number; parentLineId: string | null }) & { reportType?: ReportType };