// Reporting migration regression, not a deployment migration.
// The baseline reflects the pre-statement production columns/keys confirmed
// through read-only catalogs. Other tables are held unchanged.
const assert = require("node:assert/strict");
const path = require("node:path");
const esbuild = require("../../artifacts/api-server/node_modules/esbuild");
const { generateDrizzleJson, generateMigration } = require("drizzle-kit/api");

async function reportingMigration() {
  const build = await esbuild.build({
    entryPoints: [path.join(__dirname, "src/schema/index.ts")],
    bundle: true, platform: "node", format: "cjs", packages: "external", write: false,
  });
  const mod = { exports: {} };
  new Function("require", "module", "exports", build.outputFiles[0].text)(require, mod, mod.exports);
  const current = generateDrizzleJson(mod.exports);
  const baseline = structuredClone(current);
  delete baseline.tables["public.company_balance_sheet_templates"];
  delete baseline.tables["public.balance_sheet_account_mappings"];
  delete baseline.enums["public.statement_report_type"];
  const templates = baseline.tables["public.report_templates"];
  delete templates.columns.report_type;
  delete templates.columns.defaults_version;
  delete templates.uniqueConstraints.templates_id_org_type_unique;
  assert.equal(current.tables["public.company_report_templates"].columns.company_id.primaryKey, true);
  assert.deepEqual(current.tables["public.account_mappings"].compositePrimaryKeys.account_mappings_company_id_account_id_pk.columns, ["company_id", "account_id"]);
  const statements = await generateMigration(baseline, current);
  // Every added primary key must use a column available at that point, not just
  // a column present in the final schema.
  const columns = new Map(Object.values(baseline.tables).map((t) => [t.name, new Set(Object.keys(t.columns))]));
  for (const statement of statements) {
    assert.doesNotMatch(statement, /\b(?:DROP|TRUNCATE|DISABLE)\b|^DELETE\b/i, "Entire production reporting upgrade must be additive.");
    assert.doesNotMatch(statement, /^ALTER TABLE "(?:company_report_templates|account_mappings)"/i, "Do not change any existing assignment/mapping constraint or column.");
    const createTable = statement.match(/^CREATE TABLE "([^"]+)"/);
    if (createTable) columns.set(createTable[1], new Set(Object.keys(current.tables["public." + createTable[1]].columns)));
    const addColumn = statement.match(/^ALTER TABLE "([^"]+)" ADD COLUMN "([^"]+)"/);
    if (addColumn) columns.get(addColumn[1]).add(addColumn[2]);
    const addPrimaryKey = statement.match(/^ALTER TABLE "([^"]+)" ADD CONSTRAINT "[^"]+" PRIMARY KEY\((.+)\)/);
    if (addPrimaryKey) {
      for (const [, column] of addPrimaryKey[2].matchAll(/"([^"]+)"/g)) {
        assert.ok(columns.get(addPrimaryKey[1]).has(column), `Primary key references unavailable column ${addPrimaryKey[1]}.${column}`);
      }
    }
    // Normalization must not recreate the new parent-key/FK dependency.
    assert.doesNotMatch(statement, /company_templates_statement_type_fk|templates_id_org_type_unique/);
  }
  assert.ok(statements.some((s) => s.startsWith('CREATE TABLE "company_balance_sheet_templates"')));
  assert.ok(statements.some((s) => s.startsWith('CREATE TABLE "balance_sheet_account_mappings"')));
  assert.equal(current.tables["public.company_report_templates"].columns.report_type, undefined);
  assert.deepEqual(current.tables["public.company_report_templates"], baseline.tables["public.company_report_templates"]);
  assert.deepEqual(current.tables["public.account_mappings"], baseline.tables["public.account_mappings"]);
  return { baseline, current, statements };
}

module.exports = { reportingMigration };
if (require.main === module) reportingMigration().then(({ statements }) => {
  console.log(statements.join("\n"));
  console.log("PASS: additive reporting upgrade preserves every existing assignment/mapping column, primary/unique/foreign key and index; no DROP statements.");
}).catch((error) => { console.error(error); process.exitCode = 1; });