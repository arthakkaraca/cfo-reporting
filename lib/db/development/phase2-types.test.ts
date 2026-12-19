// Compile-only contracts. Never executed and never imported by the application.
import type { FinancialStatementLine, InsertFinancialStatementLine } from "../src/schema/financial-statement-lines";
import type { FinancialStatementSnapshot, InsertFinancialStatementSnapshot } from "../src/schema/financial-statement-snapshots";
import type { InsertFinancialSyncJob } from "../src/schema/financial-sync-jobs";
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type Assert<T extends true> = T;
export type Contracts = [
  Assert<Equal<FinancialStatementLine["reportedAmount"], string | null>>,
  Assert<Equal<FinancialStatementLine["calculatedAmount"], string | null>>,
  Assert<Equal<FinancialStatementLine["difference"], string | null>>,
  Assert<Equal<FinancialStatementSnapshot["ingestXid"], string>>,
  Assert<Equal<FinancialStatementSnapshot["leaseGeneration"], bigint>>,
  Assert<Equal<FinancialStatementSnapshot["periodMonth"], string>>,
  Assert<Equal<FinancialStatementSnapshot["capturedAt"], string>>,
  Assert<Equal<InsertFinancialSyncJob["leaseGeneration"], bigint | undefined>>,
  Assert<Equal<"ingestXid" extends keyof InsertFinancialStatementSnapshot ? true : false, false>>,
  Assert<Equal<"sourcePayloadSha256" extends keyof InsertFinancialStatementSnapshot ? true : false, false>>,
  Assert<Equal<"difference" extends keyof InsertFinancialStatementLine ? true : false, false>>,
];
