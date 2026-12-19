import assert from "node:assert/strict";
import { test } from "node:test";
import { parseReportingSelection, reportingSelectionQuery, selectedReportingCompanyIds } from "./reporting-company-selection";

const authorized = ["a", "b", "c"];
test("one, several and all reporting selections survive URL round trips", () => {
  for (const selection of [
    { mode: "explicit" as const, companyIds: ["a"] },
    { mode: "explicit" as const, companyIds: ["a", "c"] },
    { mode: "explicit" as const, companyIds: [] },
    { mode: "all" as const },
  ]) assert.deepEqual(parseReportingSelection(reportingSelectionQuery(selection), authorized), selection);
  assert.equal(parseReportingSelection(new URLSearchParams("month=2026-09"), authorized), null);
});

test("foreign IDs, duplicates and malformed modes fail closed", () => {
  assert.deepEqual(parseReportingSelection(new URLSearchParams("company=foreign"), authorized), { mode: "explicit", companyIds: [] });
  assert.deepEqual(parseReportingSelection(new URLSearchParams("company=a&company=foreign&company=a"), authorized), { mode: "explicit", companyIds: ["a"] });
  for (const query of ["companies=all&company=a", "companies=invalid", "companies=all&companies=all", "companies="]) {
    assert.deepEqual(parseReportingSelection(new URLSearchParams(query), authorized), { mode: "explicit", companyIds: [] });
  }
});

test("all expands only to the current authorized organization and empty firms stay empty", () => {
  assert.deepEqual(selectedReportingCompanyIds({ mode: "all" }, authorized), authorized);
  assert.deepEqual(selectedReportingCompanyIds({ mode: "all" }, []), []);
  assert.deepEqual(selectedReportingCompanyIds({ mode: "explicit", companyIds: ["a", "foreign", "a"] }, authorized), ["a"]);
  assert.deepEqual(selectedReportingCompanyIds({ mode: "explicit", companyIds: ["removed"] }, authorized), []);
  assert.equal(reportingSelectionQuery({ mode: "explicit", companyIds: ["c", "a", "c"] }).toString(), "company=a&company=c");
});
