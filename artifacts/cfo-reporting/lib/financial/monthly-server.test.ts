import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { getMonthlyView, monthlyLiveEnabled, refreshMonthlyStatements } from "./monthly-server";
import { state, COMPANY, SNAPSHOT } from "./fixtures/monthly-server-mocks";
import type { Tenant } from "../access";
const tenant: Tenant = { userId: "user-1", organizationId: "firm-1", organizationName: "Test firm", role: "OWNER" };
const selected = { month: "2026-09", basis: "Accrual", type: "PROFIT_AND_LOSS" };
beforeEach(() => {
  state.queries = []; state.connected = true; state.tokenCalls = 0;
  process.env.CFO_MONTHLY_QBO_APPROVED = "false";
});
test("saved GET is SELECT-only, org/company/source/basis scoped, and never calls QBO", async () => {
  const view = await getMonthlyView(tenant, COMPANY, selected);
  assert.equal(view.snapshot?.id, SNAPSHOT); assert.equal(view.snapshot?.revision, 3);
  assert.equal(view.lines[0]!.amount, "100.12345678"); assert.equal(view.lines[0]!.mappingLine, "Revenue");
  assert.equal(view.jobs[0]!.status, "FAILED"); assert.equal(state.tokenCalls, 0);
  assert(state.queries.every(q => /^\s*SELECT/.test(q.sql)));
  const history = state.queries[0]!;
  assert.deepEqual(history.params, ["firm-1", COMPANY, "integration-1", "a".repeat(64), "PROFIT_AND_LOSS", "Accrual", "2026-09-01"]);
  assert.match(history.sql, /j.status='SUCCEEDED'/); assert.match(history.sql, /s.quality_status='RECONCILED'/);
  assert.match(history.sql, /s.job_attempt=j.attempt_count AND s.lease_generation=j.lease_generation/);
  assert.match(state.queries[1]!.sql, /m.company_id=a.company_id AND m.account_id=a.id/);
});
test("MEMBER can read saved statements but cannot create jobs or refresh credentials", async () => {
  const member = { ...tenant, role: "MEMBER" as const };
  const view = await getMonthlyView(member, COMPANY, selected);
  assert.equal(view.canRefresh, false); assert.equal(view.jobs[0]!.canRetry, false);
  const count = state.queries.length;
  await assert.rejects(refreshMonthlyStatements(member, COMPANY, {}), { status: 403 });
  assert.equal(state.queries.length, count); assert.equal(state.tokenCalls, 0);
});
test("foreign company and organization fail without reading financial tables", async () => {
  await assert.rejects(getMonthlyView(tenant, "foreign-company", selected), { status: 404 });
  await assert.rejects(getMonthlyView({ ...tenant, organizationId: "firm-2" }, COMPANY, selected), { status: 404 });
  assert.equal(state.queries.length, 0);
});
test("foreign revision and injected tenant selection fields are rejected", async () => {
  await assert.rejects(getMonthlyView(tenant, COMPANY, { ...selected, snapshotId: "20000000-0000-4000-8000-000000000002" }), /not available/);
  await assert.rejects(getMonthlyView(tenant, COMPANY, { ...selected, organizationId: "firm-2" }), { status: 400 });
});
test("live approval gate rejects OWNER refresh before creating jobs, opening transactions or reading tokens", async () => {
  assert.equal(monthlyLiveEnabled(), false);
  await assert.rejects(refreshMonthlyStatements(tenant, COMPANY, { ...selected,
    requestKey: "10000000-0000-4000-8000-000000000003" }), { code: "live_sync_not_approved" });
  assert.equal(state.queries.length, 0); assert.equal(state.tokenCalls, 0);
});
test("Balance Sheet uses independently scoped mapping table without modifying existing mappings", async () => {
  await getMonthlyView(tenant, COMPANY, { ...selected, type: "BALANCE_SHEET", basis: "Cash" });
  assert.match(state.queries[1]!.sql, /public.balance_sheet_account_mappings/);
  assert.equal(state.queries[0]!.params[5], "Cash");
});
test("disconnected company does not manufacture statements or access credentials", async () => {
  state.connected = false;
  const view = await getMonthlyView(tenant, COMPANY, selected);
  assert.equal(view.connected, false); assert.equal(view.snapshot, null);
  assert.equal(state.queries.length, 0); assert.equal(state.tokenCalls, 0);
});
