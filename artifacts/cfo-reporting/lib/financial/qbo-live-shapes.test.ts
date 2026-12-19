import assert from "node:assert/strict";
import { test } from "node:test";
import emptyNativeShape from "./fixtures/qbo-no-data-account-only.json";
import { AccountingError } from "../accounting/errors";
import { parseProfitAndLoss } from "./qbo-reports";
import { aggregateFinancials } from "./aggregation";
import { periodKeys, type FinancialSnapshot, type FinancialView } from "./types";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ManagementPL from "../../components/management-pl";

const period = { start: "2025-02-01", end: "2025-02-28" };
const parse = (payload: unknown) => parseProfitAndLoss(payload, period, "Accrual");
const unsupported = (error: unknown) => error instanceof AccountingError && error.code === "unsupported_financial_report";
const populated = () => ({
  ...structuredClone(emptyNativeShape),
  Header: { ...structuredClone(emptyNativeShape.Header), Option: [{ Name: "NoReportData", Value: "false" }] },
  Columns: { Column: [{ ColType: "Account" }, { ColType: "Money" }] },
  Rows: { Row: [
    { type: "Section", group: "Income", Rows: { Row: [
      { type: "Section", Header: { ColData: [{ id: "parent", value: "Identical name" }, { value: "" }] },
        Rows: { Row: [{ type: "Data", ColData: [{ id: "child", value: "Identical name" }, { value: "10.10" }] }] },
        Summary: { ColData: [{ value: "Total parent" }, { value: "50.20" }] } },
    ] }, Summary: { ColData: [{ value: "Total Income" }, { value: "50.20" }] } },
    { type: "Section", group: "NetIncome", Summary: { ColData: [{ value: "Net Income" }, { value: "50.20" }] } },
  ] },
});

test("exact live Account-only fixture is No activity with absent native Net Income preserved", () => {
  assert.equal(emptyNativeShape.Columns.Column.length, 1);
  assert.ok(emptyNativeShape.Header.Option.some(option => option.Name === "NoReportData" && option.Value === "true"));
  const report = parse(emptyNativeShape);
  assert.equal(report.noReportData, true);
  assert.equal(report.netIncome, null);
  assert.deepEqual(report.totals, {});
  assert.deepEqual(report.accounts, []);
  const snapshot: FinancialSnapshot = { version: 1, month: "2025-02", basis: "Accrual", fiscalYearStartMonth: 1,
    reports: Object.fromEntries(periodKeys.map(p => [p, report])) as FinancialSnapshot["reports"] };
  const aggregate = aggregateFinancials(snapshot, [{
    id: "local", qboAccountId: "known", name: "Income", fullyQualifiedName: null, accountType: "Income",
    accountSubType: null, classification: "Revenue", active: true, sourcePresent: true,
  }], null);
  for (const p of periodKeys) {
    assert.equal(aggregate.accounts[0].values[p], "0");
    assert.equal(aggregate.reconciliation[p].noReportData, true);
    assert.equal(aggregate.reconciliation[p].qboNetIncome, null);
    assert.equal(aggregate.reconciliation[p].sourceNetIncome, "0");
    assert.equal(aggregate.reconciliation[p].difference, null);
    assert.equal(aggregate.reconciliation[p].reconciled, false);
    assert.deepEqual(aggregate.unmapped[p], { count: 0, netAmount: "0", absoluteAmount: "0" });
  }
  const view: FinancialView = { ...aggregate, company: { id: "company", name: "Regression company" }, month: "2025-02",
    canRefresh: false, connected: true, snapshot: { id: "snapshot", fetchedAt: report.generatedAt, basis: "Accrual", currency: "USD", fiscalYearStartMonth: 1 },
    periods: Object.fromEntries(periodKeys.map(p => [p, period])) as FinancialView["periods"], templateName: null, limitations: [] };
  const html = renderToStaticMarkup(createElement(ManagementPL, { initialData: view }));
  assert.equal((html.match(/>No activity</g) ?? []).length, 4);
  assert.equal((html.match(/QBO Net Income<\/dt><dd>Not supplied/g) ?? []).length, 4);
  assert.equal((html.match(/Not applicable — no native total/g) ?? []).length, 4);
  assert.doesNotMatch(html, />Reconciled</);
});

test("explicit no-data also supports empty Rows and two-column reports without inventing Net Income", () => {
  const empty = structuredClone(emptyNativeShape);
  empty.Rows.Row = [];
  assert.equal(parse(empty).netIncome, null);
  empty.Columns.Column.push({ ColType: "Money" });
  assert.equal(parse(empty).netIncome, null);
  assert.deepEqual(parse(empty).totals, {});
  const explicitZero = populated();
  explicitZero.Header.Option[0].Value = "true";
  explicitZero.Rows.Row = [{ type: "Section", group: "NetIncome", Summary: { ColData: [{ value: "Net Income" }, { value: "0.00" }] } }] as typeof explicitZero.Rows.Row;
  assert.equal(parse(explicitZero).netIncome, "0");
  assert.deepEqual(parse(explicitZero).totals, { NetIncome: "0" });
});

test("false, absent, or nonliteral no-data flags never permit the Account-only shape", () => {
  for (const value of ["false", "TRUE", true, undefined]) {
    const invalid = structuredClone(emptyNativeShape) as any;
    invalid.Header.Option = value === undefined ? [] : [{ Name: "NoReportData", Value: value }];
    assert.throws(() => parse(invalid), unsupported);
  }
});

test("no-data flag cannot conceal financial rows, monetary cells, IDs, or invalid metadata", () => {
  const mutations = [
    (p: any) => p.Rows.Row.push({ type: "Data", ColData: [{ id: "account", value: "Income" }] }),
    (p: any) => p.Rows.Row[0].Header.ColData[0].id = "account",
    (p: any) => p.Rows.Row[0].Summary.ColData.push({ value: "10" }),
    (p: any) => p.Rows.Row[0].Rows = { Row: [{ type: "Data", ColData: [{ value: "Name only" }] }] },
    (p: any) => p.Rows.Row[0].Rows = "malformed",
    (p: any) => p.Header.StartPeriod = "2025-01-01",
    (p: any) => p.Header.ReportBasis = "Cash",
    (p: any) => p.Header.Currency = "usd",
    (p: any) => p.Header.ReportName = "BalanceSheet",
    (p: any) => p.Header.Time = "invalid",
  ];
  for (const mutate of mutations) {
    const invalid = structuredClone(emptyNativeShape);
    mutate(invalid);
    assert.throws(() => parse(invalid), unsupported);
  }
  const contradictory = populated();
  contradictory.Header.Option[0].Value = "true";
  assert.throws(() => parse(contradictory), unsupported);
});

test("populated reports keep exact reconciliation, ID-only matching and parent-minus-descendants handling", () => {
  const report = parse(populated());
  assert.equal(report.netIncome, "50.2");
  assert.equal(report.accounts.find(a => a.qboAccountId === "parent")?.amount, "40.1");
  assert.equal(report.accounts.find(a => a.qboAccountId === "child")?.amount, "10.1");
  const snapshot: FinancialSnapshot = { version: 1, month: "2025-02", basis: "Accrual", fiscalYearStartMonth: 1,
    reports: Object.fromEntries(periodKeys.map(p => [p, report])) as FinancialSnapshot["reports"] };
  const aggregate = aggregateFinancials(snapshot, [{ id: "local", qboAccountId: "parent", name: "Renamed locally",
    fullyQualifiedName: null, accountType: "Income", accountSubType: null, classification: "Revenue", active: true, sourcePresent: true },
    { id: "wrong-id", qboAccountId: "different", name: "Identical name", fullyQualifiedName: null,
      accountType: "Income", accountSubType: null, classification: "Revenue", active: true, sourcePresent: true }], null);
  assert.equal(aggregate.accounts.find(a => a.qboAccountId === "parent")?.accountId, "local");
  assert.equal(aggregate.accounts.find(a => a.qboAccountId === "child")?.accountId, null);
  for (const p of periodKeys) {
    assert.equal(aggregate.reconciliation[p].sourceNetIncome, "50.2");
    assert.equal(aggregate.reconciliation[p].difference, "0");
    assert.equal(aggregate.reconciliation[p].reconciled, true);
    assert.equal(aggregate.reconciliation[p].noReportData, false);
  }
});

test("populated reports still reject missing or duplicate IDs, missing money, and missing native Net Income", () => {
  const mutations = [
    (p: any) => delete p.Rows.Row[0].Rows.Row[0].Rows.Row[0].ColData[0].id,
    (p: any) => p.Rows.Row[0].Rows.Row[0].Rows.Row[0].ColData[0].id = "parent",
    (p: any) => p.Rows.Row[0].Rows.Row[0].Rows.Row[0].ColData.pop(),
    (p: any) => p.Rows.Row.pop(),
    (p: any) => p.Columns.Column.pop(),
  ];
  for (const [index, mutate] of mutations.entries()) {
    const invalid = populated();
    mutate(invalid);
    assert.throws(() => parse(invalid), (error: unknown) => error instanceof AccountingError &&
      error.code === (index === 0 ? "account_ids_unavailable" : "unsupported_financial_report"));
  }
});