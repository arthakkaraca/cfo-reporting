import assert from "node:assert/strict";
import { test } from "node:test";
import { companyDestination, companyFeatureFor, featureHrefFor, storageKey, workspaceForPath } from "./workspace-navigation";

test("new workspaces and existing routes have contextual navigation", () => {
  for (const workspace of ["accounting", "reporting", "analytics"] as const) {
    assert.equal(workspaceForPath(`/workspaces/${workspace}`), workspace);
    assert.equal(companyFeatureFor(`/workspaces/${workspace}`), null);
  }
  assert.equal(workspaceForPath("/workspaces"), null);
  assert.equal(workspaceForPath("/dashboard"), null);
  assert.equal(workspaceForPath("/companies"), "accounting");
  assert.equal(workspaceForPath("/companies/company-a"), "accounting");
  for (const feature of ["accounts", "reporting", "management-pl", "financial-statements"] as const) {
    assert.equal(companyFeatureFor(`/${feature}`), feature);
    assert.equal(companyFeatureFor(`/companies/company-a/${feature}`), feature);
    assert.equal(featureHrefFor(feature), `/${feature}`);
    assert.equal(featureHrefFor(feature, "company-a"), `/companies/company-a/${feature}`);
    assert.equal(workspaceForPath(`/companies/company-a/${feature}`), feature === "accounts" ? "accounting" : "reporting");
  }
});

test("company switching preserves the active feature and relevant query only", () => {
  assert.equal(companyDestination("/companies/a/management-pl", "b", "?month=2026-09&untrusted=1"), "/companies/b/management-pl?month=2026-09");
  assert.equal(companyDestination("/management-pl", "b", "?month=2026-09"), "/companies/b/management-pl?month=2026-09");
  for (const feature of ["accounts", "reporting"] as const) {
    assert.equal(companyDestination(`/companies/a/${feature}`, "b", "?reportType=BALANCE_SHEET&untrusted=1"), `/companies/b/${feature}?reportType=BALANCE_SHEET`);
  }
  assert.equal(companyDestination("/companies/a", "b", ""), "/companies/b");
  assert.equal(companyDestination("/companies/a/accounts", null, "?reportType=BALANCE_SHEET"), "/accounts?reportType=BALANCE_SHEET");
  assert.equal(companyDestination("/companies/a", null, ""), "/companies");
  for (const path of ["/workspaces", "/workspaces/accounting", "/workspaces/reporting", "/workspaces/analytics", "/companies", "/dashboard"]) {
    assert.equal(companyDestination(path, "b", ""), null);
  }
  assert.equal(companyDestination("/management-pl", "b", "?month=2026-99"), "/companies/b/management-pl");
  assert.equal(companyDestination("/reporting", "b", "?reportType=INVALID"), "/companies/b/reporting");
});

test("financial statements keeps only validated month, basis and type", () => {
  assert.equal(companyDestination("/companies/a/financial-statements", "b", "?month=2026-03&basis=Cash&type=BALANCE_SHEET&snapshotId=x"), "/companies/b/financial-statements?month=2026-03&basis=Cash&type=BALANCE_SHEET");
  assert.equal(companyDestination("/financial-statements", "b", "?month=2026-13&basis=Bad&type=X"), "/companies/b/financial-statements");
  assert.equal(companyDestination("/companies/a/financial-statements", null, "?basis=Accrual"), "/financial-statements?basis=Accrual");
  assert.equal(companyFeatureFor("/financial-statements/example"), null);
});

test("company storage is isolated by both user and firm", () => {
  assert.notEqual(storageKey("user-a:firm-a"), storageKey("user-b:firm-a"));
  assert.notEqual(storageKey("user-a:firm-a"), storageKey("user-a:firm-b"));
});
