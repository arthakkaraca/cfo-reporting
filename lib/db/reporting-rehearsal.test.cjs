// Test-only clone builder. Never targets production, exports private data,
// runs during application startup/build, or applies a deployment migration.
const assert = require("node:assert/strict");
const { reportingMigration } = require("./reporting-migration.test.cjs");
const schema = "reporting_additive_rehearsal";
const quote = (s) => {
  assert.match(s, /^[a-z_][a-z0-9_]*$/);
  return `"${s}"`;
};
const literal = (s) => `'${s.replaceAll("'", "''")}'`;
const relocate = (sql) => sql.replace(/(?:"public"|\bpublic)\./g, `"${schema}".`);

function fingerprintExpression(catalog, namespace = schema) {
  return "jsonb_build_object(" + catalog.tables.map((t) => {
    const pk = t.constraints.find((c) => c.type === "p");
    assert.ok(pk, `Baseline ${t.name} must have a primary key.`);
    const order = pk.columns.map((c) => "t." + quote(c)).join(",");
    const projection = t.columns.map((c) => quote(c.name)).join(",");
    return literal(t.name) + ",(SELECT jsonb_build_object('rows',count(*),'fingerprint',md5(coalesce(string_agg(row_to_json(t)::text,'|' ORDER BY " + order +
      "),''))) FROM (SELECT " + projection + " FROM " + quote(namespace) + "." + quote(t.name) + ") t)";
  }).join(",") + ")";
}

async function buildRehearsal(catalog) {
  const { statements } = await reportingMigration();
  const migration = statements.map(relocate);
  const setup = [`BEGIN;`, `SET LOCAL TIME ZONE 'UTC';`, `CREATE SCHEMA ${quote(schema)};`, `SET LOCAL search_path=${quote(schema)},pg_catalog;`];
  for (const e of catalog.enums) setup.push(`CREATE TYPE ${quote(schema)}.${quote(e.name)} AS ENUM(${e.labels.map(literal).join(",")});`);
  for (const t of catalog.tables) {
    const columns = t.columns.map((c) => quote(c.name) + " " + relocate(c.type) + (c.default == null ? "" : " DEFAULT " + relocate(c.default)) + (c.notNull ? " NOT NULL" : ""));
    const constraints = t.constraints.filter((c) => c.type !== "f").map((c) => "CONSTRAINT " + quote(c.name) + " " + relocate(c.definition));
    setup.push(`CREATE TABLE ${quote(schema)}.${quote(t.name)}(${[...columns, ...constraints].join(",")});`);
    for (const i of t.indexes) setup.push(relocate(i.definition) + ";");
  }
  // Bind opaque snapshot text in small chunks into test-owned staging.
  // PostgreSQL parses JSON, so numeric(24,8) never passes through JS numbers.
  setup.push(`DO $load$ DECLARE payload jsonb := (SELECT string_agg(payload,'' ORDER BY seq)::jsonb FROM reporting_clone_inputs.snapshot_chunks); table_name text; BEGIN
    FOREACH table_name IN ARRAY ARRAY[${catalog.tables.map((t) => literal(t.name)).join(",")}] LOOP
      EXECUTE format('INSERT INTO %I.%I SELECT * FROM jsonb_populate_recordset(NULL::%I.%I,$1)',${literal(schema)},table_name,${literal(schema)},table_name) USING payload->'data'->table_name;
    END LOOP;
    IF ${fingerprintExpression(catalog)} <> payload->'fingerprints' THEN RAISE EXCEPTION 'Exact production data clone fingerprint mismatch'; END IF;
  END $load$;`);
  for (const t of catalog.tables) for (const c of t.constraints.filter((c) => c.type === "f")) {
    assert.equal(c.validated, true);
    setup.push(`ALTER TABLE ${quote(schema)}.${quote(t.name)} ADD CONSTRAINT ${quote(c.name)} ${relocate(c.definition)};`);
  }
  const oldTables = catalog.tables.map((t) => literal(t.name)).join(",");
  const integrity = `(SELECT md5(string_agg(p.oid::text||':'||p.conname||':'||pg_get_constraintdef(p.oid)||':'||p.convalidated::text,'|' ORDER BY c.relname,p.conname))
    FROM pg_constraint p JOIN pg_class c ON c.oid=p.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname=${literal(schema)} AND c.relname IN (${oldTables}))`;
  const indexes = `(SELECT md5(string_agg(i.indexrelid::text||':'||pg_get_indexdef(i.indexrelid)||':'||i.indisvalid::text,'|' ORDER BY c.relname,i.indexrelid))
    FROM pg_index i JOIN pg_class c ON c.oid=i.indrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname=${literal(schema)} AND c.relname IN (${oldTables}))`;
  const primaryMissing = `EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=${literal(schema)}
    AND c.relkind='r' AND NOT EXISTS(SELECT 1 FROM pg_constraint p WHERE p.conrelid=c.oid AND p.contype='p'))`;
  const invalid = `(EXISTS(SELECT 1 FROM pg_constraint p JOIN pg_namespace n ON n.oid=p.connamespace WHERE n.nspname=${literal(schema)} AND NOT p.convalidated)
    OR EXISTS(SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid=i.indrelid JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname=${literal(schema)} AND (NOT i.indisvalid OR NOT i.indisready)))`;
  const crossScope = `EXISTS(SELECT 1 FROM pg_constraint p JOIN pg_namespace n ON n.oid=p.connamespace JOIN pg_class r ON r.oid=p.confrelid
    JOIN pg_namespace target ON target.oid=r.relnamespace WHERE n.nspname=${literal(schema)} AND p.contype='f' AND target.nspname<>${literal(schema)})`;
  const verify = `IF ${integrity}<>original_keys OR ${indexes}<>original_indexes OR ${fingerprintExpression(catalog)}<>original_data OR ${primaryMissing} OR ${invalid} OR ${crossScope}
    THEN RAISE EXCEPTION 'Migration changed old data/key/index integrity or lost PK/FK protection'; END IF;`;
  const tests = `DO $test$ DECLARE steps jsonb := ${literal(JSON.stringify(migration))}::jsonb; original_keys text := ${integrity};
    original_indexes text := ${indexes}; original_data jsonb := ${fingerprintExpression(catalog)}; prefix integer; i integer;
    BEGIN
      FOR prefix IN 0..jsonb_array_length(steps) LOOP
        BEGIN
          IF prefix>0 THEN FOR i IN 0..prefix-1 LOOP EXECUTE steps->>i; ${verify} END LOOP; END IF;
          RAISE EXCEPTION USING ERRCODE='ZX001',MESSAGE='Intentional failure after migration prefix';
        EXCEPTION WHEN SQLSTATE 'ZX001' THEN ${verify}
        END;
      END LOOP;
      FOR i IN 0..jsonb_array_length(steps)-1 LOOP EXECUTE steps->>i; ${verify} END LOOP;
      IF EXISTS(SELECT 1 FROM ${quote(schema)}.report_templates WHERE report_type<>'PROFIT_AND_LOSS' OR defaults_version<>0)
        THEN RAISE EXCEPTION 'Legacy template additive backfill is incorrect'; END IF;
      RAISE NOTICE 'PASS: exact production data, old constraint/index OIDs and definitions retained after every step; all prefix failures rolled back; all tables always retain PKs.';
    END $test$;
    SELECT 'PASS' AS result,${catalog.tables.length} AS original_tables,${migration.length} AS migration_statements,${migration.length + 1} AS failure_prefixes,
      (SELECT count(*) FROM ${quote(schema)}.accounts) AS accounts,
      (SELECT count(*) FROM ${quote(schema)}.companies) AS companies,
      (SELECT count(*) FROM ${quote(schema)}.qbo_connections) AS connections,
      (SELECT count(*) FROM ${quote(schema)}.company_report_templates) AS original_assignments,
      (SELECT count(*) FROM ${quote(schema)}.account_mappings) AS original_mappings;
    ROLLBACK;`;
  return { schema, setup: setup.join("\n"), tests, migration };
}

module.exports = { buildRehearsal, fingerprintExpression };