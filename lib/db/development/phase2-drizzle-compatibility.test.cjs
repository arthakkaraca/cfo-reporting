// Offline only. Imports definitions, never db/src/index, drizzle.config, pg, or
// an introspection/push adapter. No database or provider connections.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const esbuild = require("../../../artifacts/api-server/node_modules/esbuild");
const { generateDrizzleJson, generateMigration } = require("drizzle-kit/api");
const { drizzle } = require("drizzle-orm/node-postgres");
const { getTableConfig } = require("drizzle-orm/pg-core");
const { splitSql } = require("./statement-rehearsal-helpers.cjs");
const root = path.resolve(__dirname, "../../..");
const approvedHash = "9aa325a67d3ca5d36ec3aab748be67b631571436e0fcc25d097e8165fe9f8ed0";
const additions = ["financial_sync_schedules", "financial_sync_jobs", "financial_statement_snapshots", "financial_statement_lines"];
const legacyModules = ["users", "organizations", "memberships", "companies", "integrations", "qbo-connections", "qbo-oauth-states", "accounts", "reporting", "financial-snapshots"];

async function loadSchema(legacy = false) {
  const build = await esbuild.build({
    ...(legacy ? { stdin: { contents: legacyModules.map(n => `export * from "./${n}";`).join("\n"), resolveDir: path.join(root, "lib/db/src/schema"), loader: "ts" } } :
      { entryPoints: [path.join(root, "lib/db/src/schema/index.ts")] }),
    bundle: true, platform: "node", format: "cjs", packages: "external", write: false,
  });
  const mod = { exports: {} };
  new Function("require", "module", "exports", build.outputFiles[0].text)(require, mod, mod.exports);
  return mod.exports;
}

// Small, fail-closed parser for the fixed approved proposal, not general SQL.
// Preserve parentheses and quoted strings in expression comparisons.
function tokens(value) {
  return (value.match(/'(?:''|[^'])*'|::|<>|<=|>=|[a-z_][a-z_0-9]*|\d+|[^\s]/gi) || []).map(t =>
    t.startsWith("'") ? t : t.toLowerCase());
}
function parts(body) {
  const list = []; let start = 0, depth = 0, quoted = false;
  for (let i = 0; i < body.length; i++) {
    if (body[i] === "'") {
      if (quoted && body[i + 1] === "'") { i++; continue; }
      quoted = !quoted; continue;
    }
    if (quoted) continue;
    if (body[i] === "(") depth++;
    if (body[i] === ")") depth--;
    if (body[i] === "," && depth === 0) { list.push(body.slice(start, i).trim()); start = i + 1; }
    assert(depth >= 0);
  }
  assert.equal(depth, 0); assert.equal(quoted, false);
  list.push(body.slice(start).trim()); return list;
}
function balanced(value) {
  assert.equal(value[0], "(");
  let depth = 0, quoted = false;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === "'") {
      if (quoted && value[i + 1] === "'") { i++; continue; }
      quoted = !quoted; continue;
    }
    if (quoted) continue;
    if (value[i] === "(") depth++;
    if (value[i] === ")" && --depth === 0) return [value.slice(1, i), value.slice(i + 1).trim()];
  }
  assert.fail("Unbalanced expression");
}
function expression(value) {
  let s = value.trim();
  while (s.startsWith("(")) {
    const [inner, rest] = balanced(s);
    if (rest) break;
    s = inner.trim();
  }
  return tokens(s);
}
const names = value => parts(value).map(x => x.trim());
function parseTable(statement) {
  const match = statement.match(/^CREATE TABLE public\.(\w+) \(([\s\S]+)\);$/);
  assert(match);
  const [, name, body] = match;
  const result = { name, columns: {}, checks: {}, fks: {}, uniques: {} };
  for (const item of parts(body)) {
    const constraint = item.match(/^CONSTRAINT (\w+) ([\s\S]+)/);
    if (constraint) {
      const [, key, spec] = constraint;
      if (/^CHECK\s/.test(spec)) {
        const [value, rest] = balanced(spec.replace(/^CHECK\s+/, ""));
        assert.equal(rest, ""); result.checks[key] = expression(value);
      } else if (spec.startsWith("UNIQUE")) {
        const [cols, rest] = balanced(spec.slice(6).trim());
        assert(["", "NOT DEFERRABLE"].includes(rest));
        result.uniques[key] = names(cols);
      } else {
        const fk = spec.match(/^FOREIGN KEY\s*\(([^)]+)\)\s+REFERENCES public\.(\w+)\s*\(([^)]+)\)\s+ON UPDATE RESTRICT ON DELETE RESTRICT(?: NOT DEFERRABLE)?$/);
        assert(fk, spec);
        result.fks[key] = { tableTo: fk[2], columnsFrom: names(fk[1]), columnsTo: names(fk[3]), onUpdate: "restrict", onDelete: "restrict" };
      }
      continue;
    }
    const col = item.match(/^(\w+) (public\.\w+|\w+)([\s\S]*)$/);
    assert(col, item);
    const [, key, type, tail] = col;
    result.columns[key] = {
      type: type.replace(/^public\./, "").replace(/^timestamptz$/, "timestamp with time zone"),
      notNull: /NOT NULL|PRIMARY KEY/.test(tail), primaryKey: /PRIMARY KEY/.test(tail),
    };
    const def = tail.match(/\bDEFAULT (.*?)(?=\s+(?:CHECK|REFERENCES|NOT NULL)|$)/);
    if (def) result.columns[key].default = expression(def[1]);
    const gen = tail.match(/GENERATED ALWAYS AS (\([\s\S]*\)) STORED$/);
    if (gen) result.columns[key].generated = expression(gen[1]);
    const check = tail.match(/\bCHECK\s+(\([\s\S]*\))$/);
    if (check) result.checks[`${name}_${key}_check`] = expression(check[1]);
    const ref = tail.match(/REFERENCES public\.(\w+)\((\w+)\) ON DELETE RESTRICT/);
    if (ref) result.fks[`${name}_${key}_fkey`] = { tableTo: ref[1], columnsFrom: [key], columnsTo: [ref[2]], onUpdate: "no action", onDelete: "restrict" };
  }
  return result;
}

async function run() {
  const proposal = fs.readFileSync(path.join(root, "docs/sql/phase-2a-financial-statements.corrected.proposed.sql"), "utf8");
  assert.equal(crypto.createHash("sha256").update(proposal).digest("hex"), approvedHash);
  const statements = splitSql(proposal);
  const schema = await loadSchema(), legacySchema = await loadSchema(true);
  const current = generateDrizzleJson(schema), baseline = generateDrizzleJson(legacySchema);
  assert.equal(Object.keys(baseline.tables).length, 18);
  assert.equal(Object.keys(current.tables).length, 22);
  for (const [name, table] of Object.entries(baseline.tables)) assert.deepEqual(current.tables[name], table, `Legacy drift: ${name}`);
  assert.deepEqual(current.enums, baseline.enums);
  const counters = { tables: 0, columns: 0, checks: 0, foreignKeys: 0, uniques: 0, indexes: 0, domains: 0 };
  for (const statement of statements.filter(s => s.startsWith("CREATE DOMAIN"))) {
    const m = statement.match(/^CREATE DOMAIN public\.(\w+) AS numeric\s+CHECK (\([\s\S]*\));$/);
    assert(m); assert.deepEqual(expression(schema.financialAmountDomains[m[1]]), expression(m[2]));
    counters.domains++;
  }
  for (const statement of statements.filter(s => s.startsWith("CREATE TABLE"))) {
    const expected = parseTable(statement), actual = current.tables[`public.${expected.name}`];
    assert(actual, expected.name);
    assert.deepEqual(Object.keys(actual.columns), Object.keys(expected.columns));
    for (const [key, col] of Object.entries(expected.columns)) {
      const a = actual.columns[key];
      assert.deepEqual({ type: a.type, notNull: a.notNull, primaryKey: a.primaryKey }, { type: col.type, notNull: col.notNull, primaryKey: col.primaryKey }, `${expected.name}.${key}`);
      const def = a.default === undefined ? undefined : expression(String(a.default));
      assert.deepEqual(def, col.default, `Default ${expected.name}.${key}`);
      assert.deepEqual(a.generated ? expression(a.generated.as) : undefined, col.generated, `Generated ${key}`);
      if (a.generated) assert.equal(a.generated.type, "stored");
      counters.columns++;
    }
    assert.deepEqual(Object.keys(actual.checkConstraints).sort(), Object.keys(expected.checks).sort());
    for (const [key, value] of Object.entries(expected.checks)) {
      assert.deepEqual(expression(actual.checkConstraints[key].value), value, `Check ${key}`); counters.checks++;
    }
    assert.deepEqual(Object.keys(actual.foreignKeys).sort(), Object.keys(expected.fks).sort());
    for (const [key, fk] of Object.entries(expected.fks)) {
      const a = actual.foreignKeys[key];
      assert.deepEqual({ tableTo: a.tableTo, columnsFrom: a.columnsFrom, columnsTo: a.columnsTo, onUpdate: a.onUpdate, onDelete: a.onDelete }, fk, `FK ${key}`);
      counters.foreignKeys++;
    }
    assert.deepEqual(Object.keys(actual.uniqueConstraints).sort(), Object.keys(expected.uniques).sort());
    for (const [key, cols] of Object.entries(expected.uniques)) {
      assert.deepEqual(actual.uniqueConstraints[key].columns, cols); counters.uniques++;
    }
    counters.tables++;
  }
  for (const statement of statements.filter(s => /^CREATE (?:UNIQUE )?INDEX/.test(s))) {
    const m = statement.match(/^CREATE (UNIQUE )?INDEX (\w+)\s+ON public\.(\w+)\s*\(([^)]+)\)(?:\s+WHERE ([\s\S]+?))?;$/);
    assert(m, statement);
    const actual = current.tables[`public.${m[3]}`].indexes[m[2]];
    assert(actual, m[2]);
    assert.equal(actual.isUnique, Boolean(m[1]));
    assert.equal(actual.method, "btree"); assert.equal(actual.concurrently, false);
    assert.deepEqual(actual.columns.map(c => [c.expression, c.asc, c.nulls]),
      parts(m[4]).map(c => { const [name, order] = c.split(/\s+/); return [name, order !== "DESC", order === "DESC" ? "first" : "last"]; }), m[2]);
    assert.deepEqual(actual.where ? expression(actual.where) : undefined, m[5] ? expression(m[5]) : undefined);
    counters.indexes++;
  }
  assert.equal(counters.indexes, additions.reduce((n, t) => n + Object.keys(current.tables[`public.${t}`].indexes).length, 0));

  // Neither defaults nor generated columns can smuggle lossy JS numbers in.
  const line = schema.financialStatementLinesTable, snapshot = schema.financialStatementSnapshotsTable;
  assert.equal(line.reportedAmount.mapToDriverValue("9999999999999999.12345678"), "9999999999999999.12345678");
  assert.equal(line.calculatedAmount.mapToDriverValue("-999999999999999999999999.12345678"), "-999999999999999999999999.12345678");
  for (const bad of [0.1, "NaN", "Infinity", "1e3", "10000000000000000", "1.123456789"]) assert.throws(() => line.reportedAmount.mapToDriverValue(bad));
  assert.equal(line.reportedAmount.mapToDriverValue("1.12345678000"), "1.12345678000");
  assert.equal(snapshot.ingestXid.mapToDriverValue("18446744073709551615"), "18446744073709551615");
  for (const bad of [1, "18446744073709551616", "-1"]) assert.throws(() => snapshot.ingestXid.mapToDriverValue(bad));
  assert.equal(snapshot.ingestXid.mapFromDriverValue("9007199254740993"), "9007199254740993");
  assert.throws(() => snapshot.ingestXid.mapFromDriverValue(9007199254740993), /Invalid xid8/);
  assert.equal(schema.financialSyncJobsTable.leaseGeneration.mapFromDriverValue("9007199254740993"), 9007199254740993n);

  const db = drizzle.mock({ schema });
  const insert = db.insert(snapshot).values({
    organizationId: "00000000-0000-0000-0000-000000000001", companyId: "00000000-0000-0000-0000-000000000002",
    integrationId: "00000000-0000-0000-0000-000000000003", sourceIdentity: "a".repeat(64),
    jobId: "00000000-0000-0000-0000-000000000004", jobAttempt: 1,
    leaseId: "00000000-0000-0000-0000-000000000005", leaseGeneration: 1n,
    syncRunId: "00000000-0000-0000-0000-000000000006", statementType: "PROFIT_AND_LOSS",
    requestedMonth: "2026-09-01", periodKind: "MONTHLY", periodMonth: "2026-09-01", periodStart: "2026-09-01", periodEnd: "2026-09-30",
    accountingBasis: "Accrual", fiscalYearStartMonth: 1, capturedAt: "2026-10-01T01:00:00.123456Z",
    parserVersion: "1", qualityStatus: "UNSUPPORTED", sourceReport: {}, expectedLineCount: 0,
  }).toSQL();
  assert.match(insert.sql, /NULL/);
  assert.equal(getTableConfig(line).columns.find(c => c.name === "difference").generated.mode, "stored");
  assert.equal(getTableConfig(line).columns.find(c => c.name === "difference").generated.type, "always");
  assert.equal(snapshot.ingestXid.hasDefault, true);
  assert.equal(current.tables["public.financial_statement_snapshots"].columns.ingest_xid.default, undefined);
  assert.equal(current.tables["public.financial_statement_snapshots"].columns.source_payload_sha256.default, undefined);
  assert.match(statements.find(s => s.startsWith("CREATE CONSTRAINT TRIGGER")), /DEFERRABLE INITIALLY DEFERRED/);
  assert.equal(statements.filter(s => /^CREATE (?:CONSTRAINT )?TRIGGER/.test(s)).length, 6);
  assert.equal(statements.filter(s => /^CREATE FUNCTION/.test(s)).length, 5);
  assert.match(statements.find(s => s.startsWith("CREATE FUNCTION public.financial_history_immutable")), /RAISE EXCEPTION 'Financial source history is append-only'/);

  const diff = await generateMigration(baseline, current);
  assert(diff.length);
  for (const statement of diff) {
    assert.doesNotMatch(statement, /\b(?:DROP|TRUNCATE|DISABLE)\b|^(?:UPDATE|DELETE|INSERT)\b/i);
    assert.doesNotMatch(statement, /"public\.financial_(?:source|calculated)_amount"/, "Custom domain must not be quoted as a dotted identifier");
    const target = statement.match(/^(?:CREATE TABLE|ALTER TABLE) "([^"]+)"/) ||
      statement.match(/^CREATE (?:UNIQUE )?INDEX "[^"]+" ON "([^"]+)"/);
    assert(target && additions.includes(target[1]), `Unexpected change: ${statement}`);
  }
  assert.deepEqual(await generateMigration(current, generateDrizzleJson(schema)), [], "Declaration snapshot round-trip must be no-op");
  // Evaluate the config guard with an empty synthetic environment. This does
  // NOT invoke drizzle-kit push or import the application connection module.
  const configBuild = await esbuild.build({
    entryPoints: [path.join(root, "lib/db/drizzle.config.ts")], bundle: true,
    platform: "node", format: "cjs", packages: "external", write: false,
  });
  for (const args of [["node", "drizzle-kit", "push"], ["node", "drizzle-kit", "push", "--force"]]) {
    const mod = { exports: {} };
    assert.throws(() => new Function("require", "module", "exports", "process", "__dirname", configBuild.outputFiles[0].text)(
      require, mod, mod.exports, { argv: args, env: {} }, path.join(root, "lib/db")),
    /Schema push is disabled/);
  }
  assert.doesNotMatch(fs.readFileSync(path.join(root, "scripts/post-merge.sh"), "utf8"),
    /^\s*pnpm[^\n]*\bpush(?:-force)?\b/m, "Post-merge setup must not apply schema changes");
  // This is intentionally not an executable migration: domains and triggers
  // are absent from drizzle-kit output. No migration journal is touched.
  const output = path.join(root, "generated-artifacts/phase-2a-drizzle");
  fs.mkdirSync(output, { recursive: true });
  fs.writeFileSync(path.join(output, "schema-diff.review-only.sql"),
    "-- REVIEW ONLY. INCOMPLETE: domains, functions and triggers require explicit approved SQL.\n-- Do NOT execute this generated comparison.\n\n" + diff.join("\n\n") + "\n");
  fs.writeFileSync(path.join(output, "summary.json"), JSON.stringify({ approvedHash, baselineTables: 18, proposedTables: 22, counters, diffStatements: diff.length, destructiveChanges: 0, legacySchemaChanges: 0, declarationRoundTrip: "no-op", databaseConnections: 0, limitations: ["Offline only; no live catalog comparison", "Drizzle omits domains/functions/triggers", "NOT DEFERRABLE is PostgreSQL default, not serialized by Drizzle"] }, null, 2) + "\n");
  console.log("PASS: offline Phase 2A Drizzle compatibility", JSON.stringify({ counters, diffStatements: diff.length, legacyTablesUnchanged: 18, databaseConnections: 0 }));
  return { current, baseline, schema };
}
module.exports = { run, loadSchema, additions };
if (require.main === module) run().catch(error => { console.error(error); process.exitCode = 1; });
