// Development-side SQL inspection only; never applies database DDL.
const assert = require("node:assert/strict");
const { generateMigration } = require("drizzle-kit/api");
const { reportingMigration } = require("./reporting-migration.test.cjs");
async function financialMigration() {
  const { current } = await reportingMigration();
  const before = structuredClone(current);
  delete before.tables["public.financial_report_snapshots"];
  const statements = await generateMigration(before, current);
  assert.equal(statements.length, 5);
  for (const statement of statements) {
    assert.doesNotMatch(statement, /\bDROP\b|\bTRUNCATE\b|^DELETE\b|^UPDATE\b/i);
    assert.ok(statement.startsWith('CREATE TABLE "financial_report_snapshots"') ||
      statement.startsWith('ALTER TABLE "financial_report_snapshots" ADD CONSTRAINT') ||
      statement.startsWith('CREATE INDEX "financial_snapshots_company_month_fetched_idx"'));
  }
  for (const [name, table] of Object.entries(before.tables)) assert.deepEqual(table, current.tables[name]);
  return statements;
}
module.exports = { financialMigration };
if (require.main === module) financialMigration().then(sql => {
  console.info(sql.join("\n"));
  console.info("PASS: five additive statements; all pre-existing tables/keys unchanged.");
}).catch(error => { console.error(error); process.exitCode = 1; });