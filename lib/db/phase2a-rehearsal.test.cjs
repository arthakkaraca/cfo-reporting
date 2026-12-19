// Explicitly approved, development-only rehearsal. Never imported by the app.
// All DDL and copied rows live in one rollback-only transaction.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const crypto = require("node:crypto");
const { Client } = require("pg");
const APPROVED_SHA = "61586ce58654cbda041bd3e68c3007f224ecfb9a765350fa465f705e5795dc0c";
const schema = "financial_rehearsal_" + crypto.randomBytes(6).toString("hex");
const ident = s => {
  assert.match(s, /^[a-z_][a-z0-9_]*$/);
  return `"${s}"`;
};
const relocate = sql => sql.replace(/\bpublic\.(?!integration_provider\b|statement_report_type\b)/g, `${schema}.`)
  .replace(/search_path = pg_catalog, public/g, `search_path = pg_catalog, ${schema}`);

// Split SQL without splitting quoted PL/pgSQL bodies or comments.
function splitSql(sql) {
  const result = [];
  let start = 0, quote = null, comment = null;
  for (let i = 0; i < sql.length; i++) {
    if (comment === "--") { if (sql[i] === "\n") comment = null; continue; }
    if (comment === "/*") { if (sql.slice(i, i + 2) === "*/") { comment = null; i++; } continue; }
    if (quote) {
      if (sql.startsWith(quote, i)) {
        if (quote === "'" && sql[i + 1] === "'") { i++; continue; }
        i += quote.length - 1; quote = null;
      }
      continue;
    }
    if (["--", "/*"].includes(sql.slice(i, i + 2))) { comment = sql.slice(i, i + 2); i++; continue; }
    if (sql[i] === "'" || sql[i] === '"') { quote = sql[i]; continue; }
    const dollar = sql.slice(i).match(/^\$(?:[A-Za-z_][A-Za-z_0-9]*)?\$/);
    if (dollar) { quote = dollar[0]; i += quote.length - 1; continue; }
    if (sql[i] === ";") { result.push(sql.slice(start, i + 1)); start = i + 1; }
  }
  return result.filter(s => s.replace(/--[^\n]*/g, "").trim());
}
async function main() {
  assert.ok(process.argv.includes("--development-only"), "Explicit development-only flag required");
  assert.ok(process.argv.includes(`--approved-sha=${APPROVED_SHA}`), "Exact approval required");
  assert.notEqual(process.env.REPLIT_DEPLOYMENT, "1");
  assert.notEqual(process.env.NODE_ENV, "production");
  const proposal = fs.readFileSync("docs/sql/phase-2a-financial-statements.proposed.sql", "utf8");
  assert.equal(crypto.createHash("sha256").update(proposal).digest("hex"), APPROVED_SHA);
  const ddl = splitSql(proposal).filter(s => /^\s*CREATE\b/i.test(s.replace(/--[^\n]*/g, "")));
  assert.equal(ddl.length, 32);
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  const query = (sql, params) => db.query(sql, params);
  let passed = 0;
  async function catalog(namespace) {
    // pg_get_constraintdef qualifies names based on search_path. Hold that
    // constant so changing the test path cannot create a false schema diff.
    const previous = (await query("SHOW search_path")).rows[0].search_path;
    await query("SELECT set_config('search_path','pg_catalog',false)");
    const value = (await query(`SELECT jsonb_build_object(
      'constraints', (SELECT jsonb_agg(jsonb_build_array(c.oid,c.conname,pg_get_constraintdef(c.oid),c.convalidated) ORDER BY c.oid)
        FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname=$1),
      'indexes', (SELECT jsonb_agg(jsonb_build_array(i.indexrelid,pg_get_indexdef(i.indexrelid),i.indisvalid,i.indisready) ORDER BY i.indexrelid)
        FROM pg_index i JOIN pg_class t ON t.oid=i.indrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname=$1)
      ) AS value`, [namespace])).rows[0].value;
    await query("SELECT set_config('search_path',$1,false)",[previous]);
    return value;
  }
  async function rows(namespace, tables) {
    const hashes = {};
    for (const table of tables) {
      // Hash on PostgreSQL; do not export private rows or convert exact decimals through JS.
      hashes[table] = (await query(`SELECT count(*)::text AS count,
        md5(coalesce(string_agg(row_to_json(t)::text,'|' ORDER BY row_to_json(t)::text),'')) AS hash
        FROM ${ident(namespace)}.${ident(table)} t`)).rows[0];
    }
    return hashes;
  }
  async function test(name, fn, expected) {
    await query("SAVEPOINT specimen");
    let error;
    try {
      await fn();
      await query("SET CONSTRAINTS ALL IMMEDIATE");
    } catch (e) { error = e; }
    await query("ROLLBACK TO SAVEPOINT specimen");
    await query("RELEASE SAVEPOINT specimen");
    if (expected) {
      assert.ok(error, `${name}: expected rejection`);
      assert.match(error.message, expected, `${name}: ${error.message}`);
    } else if (error) { throw new Error(`${name}: ${error.message}`, { cause: error }); }
    console.log(`PASS ${++passed}: ${name}`);
  }
  try {
    await query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    await query("SET LOCAL lock_timeout='2s'; SET LOCAL statement_timeout='30s'; SET LOCAL TIME ZONE 'UTC'");
    const tables = (await query(`SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename`)).rows.map(r => r.tablename);
    assert.ok(!tables.some(t => ["financial_sync_jobs", "financial_statement_snapshots", "financial_sync_schedules", "financial_statement_lines"].includes(t)),
      "Canonical tables already exist: stop and inspect");
    const publicCatalog = await catalog("public");
    const publicRows = await rows("public", tables);
    await query(`CREATE SCHEMA ${ident(schema)}`);
    for (const table of tables) {
      await query(`CREATE TABLE ${ident(schema)}.${ident(table)} (LIKE public.${ident(table)} INCLUDING ALL)`);
      await query(`INSERT INTO ${ident(schema)}.${ident(table)} SELECT * FROM public.${ident(table)}`);
    }
    const foreignKeys = (await query(`SELECT t.relname, c.conname, pg_get_constraintdef(c.oid) AS definition
      FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
      WHERE n.nspname='public' AND c.contype='f' ORDER BY t.relname,c.conname`)).rows;
    for (const fk of foreignKeys) {
      // pg_get_constraintdef omits public when it is on search_path.
      const definition = fk.definition.replace(/REFERENCES (?:public\.)?("?)([a-z_][a-z_0-9]*)\1\(/g,
        (_, q, name) => `REFERENCES ${ident(schema)}.${ident(name)}(`);
      await query(`ALTER TABLE ${ident(schema)}.${ident(fk.relname)} ADD CONSTRAINT ${ident(fk.conname)} ${definition}`);
    }
    assert.deepEqual(await rows(schema, tables), publicRows);
    const cloneCatalog = await catalog(schema);
    const legacyCheck = async () => {
      const current = await catalog(schema);
      // New objects may be added; every original key/index OID and definition must survive.
      for (const key of ["constraints", "indexes"]) {
        const currentByOid = new Map(current[key].map(row => [row[0], row]));
        for (const old of cloneCatalog[key]) assert.deepEqual(currentByOid.get(old[0]), old);
      }
      assert.deepEqual(await rows(schema, tables), publicRows);
    };
    // Interrupt at EVERY prefix. Rolling back each prefix must restore the original clone.
    for (let prefix = 1; prefix <= ddl.length; prefix++) {
      await query("SAVEPOINT interruption");
      for (let i = 0; i < prefix; i++) {
        await query(relocate(ddl[i]));
        await legacyCheck();
      }
      await query("ROLLBACK TO SAVEPOINT interruption; RELEASE SAVEPOINT interruption");
      assert.deepEqual(await catalog(schema), cloneCatalog);
      await legacyCheck();
    }
    console.log(`PASS: all ${ddl.length} DDL prefixes compile and roll back; original rows/keys/index OIDs preserved`);
    for (const statement of ddl) await query(relocate(statement));
    await query(`SET LOCAL search_path=${ident(schema)},pg_catalog,public`);
    const q = s => query(s);
    const id = () => crypto.randomUUID();
    const org = id(), otherOrg = id(), user = id(), otherUser = id(), company = id(), otherCompany = id(), integration = id(), otherIntegration = id(), shop = id(), run = id(), schedule = id();
    const source = crypto.createHash("sha256").update("synthetic-rehearsal-realm").digest("hex");
    const job = id(), lease = id();
    await query(`INSERT INTO organizations(id,name) VALUES($1,'rehearsal'),($2,'other')`, [org, otherOrg]);
    await query(`INSERT INTO users(id,clerk_id) VALUES($1,$3),($2,$4)`, [user, otherUser, id(), id()]);
    await query(`INSERT INTO organization_memberships(user_id,organization_id,role) VALUES($1,$2,'OWNER')`, [user, org]);
    await query(`INSERT INTO companies(id,organization_id,name) VALUES($1,$2,'rehearsal'),($3,$4,'other')`, [company, org, otherCompany, otherOrg]);
    await query(`INSERT INTO integrations(id,company_id,provider,name) VALUES($1,$2,'QUICKBOOKS_ONLINE','test'),($3,$4,'QUICKBOOKS_ONLINE','other'),($5,$2,'SHOPIFY','shop')`,
      [integration, company, otherIntegration, otherCompany, shop]);
    await query(`INSERT INTO qbo_connections(company_id,integration_id,realm_id,encrypted_access_token,encrypted_refresh_token,access_token_expires_at,refresh_token_expires_at)
      VALUES($1,$2,'synthetic-rehearsal-realm','synthetic-not-a-token','synthetic-not-a-token',now()+interval '1 hour',now()+interval '1 day')`, [company, integration]);
    await query(`INSERT INTO sync_runs(id,company_id,integration_id,sync_type,initiated_by_user_id)
      VALUES($1,$2,$3,'QBO_FINANCIAL_STATEMENTS',$4)`, [run, company, integration, user]);
    const scheduleRow = { id: schedule, organization_id: org, company_id: company, integration_id: integration, source_identity: source, statement_type: "PROFIT_AND_LOSS", authorized_by_user_id: user };
    async function insert(table, values) {
      const keys = Object.keys(values);
      return query(`INSERT INTO ${ident(schema)}.${ident(table)}(${keys.map(ident).join(",")}) VALUES(${keys.map((_,i) => "$"+(i+1)).join(",")})`, Object.values(values));
    }
    await insert("financial_sync_schedules", scheduleRow);
    const jobRow = {
      id: job, batch_id: id(), organization_id: org, company_id: company, integration_id: integration,
      source_identity: source, statement_type: "PROFIT_AND_LOSS", reporting_month: "2026-09-01",
      accounting_basis: "Accrual", requested_by_user_id: user, trigger_kind: "MANUAL",
      request_key: crypto.randomBytes(32).toString("hex"), status: "RUNNING", attempt_count: 1,
      lease_id: lease, lease_generation: "1", lease_expires_at: "2199-01-01", started_at: "2026-10-01"
    };
    await insert("financial_sync_jobs", jobRow);
    const snapshotRow = {
      id: id(), organization_id: org, company_id: company, integration_id: integration, source_identity: source,
      job_id: job, job_attempt: 1, lease_id: lease, lease_generation: "1", sync_run_id: run,
      statement_type: "PROFIT_AND_LOSS", requested_month: "2026-09-01", period_kind: "MONTHLY",
      period_month: "2026-09-01", period_start: "2026-09-01", period_end: "2026-09-30",
      accounting_basis: "Accrual", currency: "USD", fiscal_year_start_month: 1,
      source_generated_at: "2026-10-01", captured_at: "2026-10-01", parser_version: "rehearsal",
      quality_status: "RECONCILED", source_report: "{}", expected_line_count: 2
    };
    async function publish(overrides = {}, lines = null) {
      const snap = { ...snapshotRow, id: id(), ...overrides };
      await insert("financial_statement_snapshots", snap);
      const base = { snapshot_id: snap.id, organization_id: org, company_id: company, integration_id: integration, statement_type: snap.statement_type, source_path: "synthetic", source_name: "synthetic" };
      const defaults = [
        { line_key: "account", row_kind: "ACCOUNT", qbo_account_id: "synthetic-account", section_code: "Income", reported_amount: "10.12345678" },
        { line_key: "control", row_kind: "CONTROL", control_key: "PL_NET_INCOME", reported_amount: "10.12345678", calculated_amount: "10.12345678" }
      ];
      for (const line of lines ?? defaults) await insert("financial_statement_lines", { ...base, ...line });
      return snap.id;
    }
    for (const value of ["0.000000001","10000000000000000","-10000000000000000","NaN","Infinity","-Infinity"]) {
      await test(`reject source decimal ${value}`, () => query(`SELECT $1::${schema}.financial_source_amount`, [value]), /financial_source_amount/);
    }
    await test("accept exact decimal limits", () => q(`SELECT '9999999999999999.99999999'::${schema}.financial_source_amount, '-9999999999999999.99999999'::${schema}.financial_source_amount`));
    for (const value of ["0.000000001", "1000000000000000000000000", "NaN", "Infinity"]) {
      await test(`reject calculated decimal ${value}`, () => query(`SELECT $1::${schema}.financial_calculated_amount`, [value]), /financial_calculated_amount/);
    }
    const freshJob = overrides => insert("financial_sync_jobs", { ...jobRow, id: id(), request_key: crypto.randomBytes(32).toString("hex"), status: "QUEUED", lease_id: null, lease_expires_at: null, ...overrides });
    for (const [name, change, error] of [
      ["schedule foreign firm", { organization_id: otherOrg }, /fin_schedule_company_org_fk/],
      ["schedule foreign integration", { integration_id: otherIntegration }, /fin_schedule_integration_fk/],
      ["schedule wrong provider", { integration_id: shop, provider: "SHOPIFY" }, /fin_schedule_provider_ck/],
      ["schedule nonexistent authorizer", { authorized_by_user_id: id() }, /foreign key/],
      ["schedule disabled default", {}, null],
      ["enabled schedule needs next run", { enabled: true }, /fin_schedule_enabled_ck/],
    ]) await test(name, () => insert("financial_sync_schedules", { ...scheduleRow, id: id(), ...change }), error);
    for (const [name, change, error] of [
      ["job foreign firm", { organization_id: otherOrg }, /fin_job_company_org_fk/],
      ["job foreign integration", { integration_id: otherIntegration }, /fin_job_integration_fk/],
      ["job wrong provider", { integration_id: shop, provider: "SHOPIFY" }, /fin_job_provider_ck/],
      ["job nonexistent requester", { requested_by_user_id: id() }, /foreign key/],
      ["scheduled job wrong source", { trigger_kind: "SCHEDULED", schedule_id: schedule, scheduled_for_month: "2026-10-01", source_identity: "a".repeat(64) }, /fin_job_schedule_fk/],
      ["scheduled job wrong authorizer", { trigger_kind: "SCHEDULED", schedule_id: schedule, scheduled_for_month: "2026-10-01", requested_by_user_id: otherUser }, /fin_job_schedule_fk/],
      ["scheduled nullable-key bypass", { trigger_kind: "SCHEDULED", schedule_id: null, scheduled_for_month: "2026-10-01" }, /fin_job_schedule_ck/],
      ["scheduled job valid", { trigger_kind: "SCHEDULED", schedule_id: schedule, scheduled_for_month: "2026-10-01" }, null],
      ["request month must start month", { reporting_month: "2026-09-02" }, /check constraint/],
      ["request bounds", { reporting_month: "1899-01-01" }, /check constraint/],
      ["running requires lease", { status: "RUNNING" }, /fin_job_lease_ck/],
    ]) await test(name, () => freshJob(change), error);
    await test("one running job per company", () => freshJob({status:"RUNNING",lease_id:id(),lease_expires_at:"2199-01-01"}), /fin_job_one_running_company_idx/);
    await test("exact native P&L publication and generated hash/difference", async () => {
      const snapId = await publish();
      const r = (await query(`SELECT source_payload_sha256 = encode(sha256(convert_to(source_report::text,'UTF8')),'hex') AS valid FROM financial_statement_snapshots WHERE id=$1`,[snapId])).rows[0];
      assert.equal(r.valid,true);
      assert.equal((await query(`SELECT difference::text FROM financial_statement_lines WHERE snapshot_id=$1 AND row_kind='CONTROL'`,[snapId])).rows[0].difference,"0.00000000");
    });
    for (const [name, change, error] of [
      ["snapshot foreign firm", {organization_id:otherOrg}, /scope changed/],
      ["snapshot foreign company", {company_id:otherCompany}, /source identity changed/],
      ["snapshot foreign integration", {integration_id:otherIntegration}, /source identity changed/],
      ["snapshot different source", {source_identity:"a".repeat(64)}, /source identity changed/],
      ["snapshot missing run", {sync_run_id:id()}, /execution run/],
      ["snapshot wrong request month", {requested_month:"2026-10-01"}, /fin_snapshot_job_fk/],
      ["snapshot different basis", {accounting_basis:"Cash"}, /fin_snapshot_job_fk/],
      ["stale lease token", {lease_id:id()}, /lease is not valid/],
      ["stale attempt", {job_attempt:2}, /lease is not valid/],
      ["stale generation", {lease_generation:"2"}, /lease is not valid/],
      ["monthly missing start", {period_start:null}, /fin_snapshot_period_ck/],
      ["monthly wrong start", {period_start:"2026-08-01"}, /fin_snapshot_period_ck/],
      ["monthly wrong end", {period_end:"2026-09-29"}, /fin_snapshot_month_ck/],
      ["monthly future comparison", {period_month:"2026-10-01"}, /fin_snapshot_month_ck/],
      ["fiscal YTD wrong start", {period_kind:"FISCAL_YTD",period_start:"2026-02-01"}, /fin_snapshot_period_ck/],
      ["valid fiscal YTD", {period_kind:"FISCAL_YTD",period_start:"2026-01-01"}, null],
      ["valid earliest prior-year fact", {period_month:"1899-09-01",period_start:"1899-09-01",period_end:"1899-09-30"}, null],
      ["no-activity requires native flag", {quality_status:"NO_ACTIVITY"}, /fin_snapshot_quality_ck/],
      ["no-activity rejects activity", {quality_status:"NO_ACTIVITY",no_report_data:true}, /contains monetary activity/],
      ["usable needs currency", {currency:null}, /fin_snapshot_source_time_ck/],
      ["usable needs generated time", {source_generated_at:null}, /fin_snapshot_source_time_ck/],
    ]) await test(name, () => publish(change), error);
    for (const [column,value] of [["sync_type","QBO_ACCOUNTS"],["integration_id",shop],["initiated_by_user_id",otherUser]]) {
      await test(`run rejects wrong ${column}`, async () => {
        await query(`UPDATE sync_runs SET ${ident(column)}=$1 WHERE id=$2`,[value,run]);
        await publish();
      }, /execution run/);
    }
    await test("expired lease",async()=>{await query("UPDATE financial_sync_jobs SET lease_expires_at=now()-interval '1 minute' WHERE id=$1",[job]);await publish();},/lease is not valid/);
    await test("revoked manager role",async()=>{await query("UPDATE organization_memberships SET role='MEMBER' WHERE user_id=$1",[user]);await publish();},/not authorized/);
    await test("deleted membership does not block revocation but blocks publish",async()=>{await query("DELETE FROM organization_memberships WHERE user_id=$1",[user]);await publish();},/not authorized/);
    await test("ADMIN still authorized",async()=>{await query("UPDATE organization_memberships SET role='ADMIN' WHERE user_id=$1",[user]);await publish();});
    await test("reconnected realm cannot reuse source",async()=>{await query("UPDATE qbo_connections SET realm_id='changed-synthetic-realm' WHERE company_id=$1",[company]);await publish();},/source identity changed/);
    await test("deferred completeness rejects missing rows",()=>publish({expected_line_count:3}),/line count is incomplete/);
    await test("native controls mandatory",()=>publish({expected_line_count:0},[]),/net-income control is missing/);
    await test("no-activity with absent native monetary totals remains NULL",()=>publish({quality_status:"NO_ACTIVITY",no_report_data:true,expected_line_count:1},[
      {line_key:"control",row_kind:"CONTROL",control_key:"PL_NET_INCOME",reported_amount:null,calculated_amount:"0"}]));
    await test("unsupported unknown header retained",()=>publish({quality_status:"UNSUPPORTED",currency:null,source_generated_at:null,expected_line_count:0},[]));
    await test("unreconciled evidence retained",()=>publish({quality_status:"UNRECONCILED",expected_line_count:0},[]));
    const account = {line_key:"a",row_kind:"ACCOUNT",qbo_account_id:"a",section_code:"Income",reported_amount:"10"};
    const control = {line_key:"c",row_kind:"CONTROL",control_key:"PL_NET_INCOME",reported_amount:"10",calculated_amount:"10"};
    for (const [name,lines,error] of [
      ["native mismatch", [account,{...control,reported_amount:"11"}], /mismatched controls/],
      ["native NULL not zero", [account,{...control,reported_amount:null}], /mismatched controls/],
      ["calculated control inconsistent with account sum",[account,{...control,reported_amount:"11",calculated_amount:"11"}], /net-income control/],
      ["duplicate accounts",[account,{...account,line_key:"b"},control], /fin_line_account_uq/],
      ["duplicate controls",[account,control,{...control,line_key:"d"}], /fin_line_control_uq/],
      ["line foreign company",[{...account,company_id:otherCompany},control], /fin_line_parent_fk/],
      ["line foreign firm",[{...account,organization_id:otherOrg},control], /fin_line_parent_fk/],
      ["line foreign integration",[{...account,integration_id:otherIntegration},control], /fin_line_parent_fk/],
      ["line wrong statement",[{...account,statement_type:"BALANCE_SHEET",section_code:"Assets"},control], /fin_line_parent_fk/],
      ["line null parent scope",[{...account,company_id:null},control], /not-null/],
    ]) await test(name,()=>publish({expected_line_count:lines.length},lines),error);
    for (const [name,sql,error] of [
      ["job identity pinned",`UPDATE financial_sync_jobs SET source_identity=repeat('a',64)`,/identity is immutable/],
      ["job basis pinned",`UPDATE financial_sync_jobs SET accounting_basis='Cash'`,/cannot be reset/],
      ["job fencing cannot decrease",`UPDATE financial_sync_jobs SET lease_generation=0`,/cannot be reset/],
    ]) await test(name,()=>q(sql+` WHERE id='${job}'`),error);
    for (const table of ["financial_statement_snapshots","financial_statement_lines"]) for (const verb of ["UPDATE","DELETE"]) {
      await test(`${table} ${verb} is append-only`,async()=>{
        await publish();
        await q(verb==="UPDATE"?`UPDATE ${table} SET id=id`:`DELETE FROM ${table}`);
      },/append-only/);
    }
    const bsLines = [
      {line_key:"a",row_kind:"ACCOUNT",qbo_account_id:"asset",section_code:"Assets",reported_amount:"30"},
      {line_key:"l",row_kind:"ACCOUNT",qbo_account_id:"liability",section_code:"Liabilities",reported_amount:"10"},
      {line_key:"e",row_kind:"SYSTEM",section_code:"Equity",reported_amount:"20"},
      {line_key:"ca",row_kind:"CONTROL",control_key:"BS_TOTAL_ASSETS",reported_amount:"30",calculated_amount:"30"},
      {line_key:"cl",row_kind:"CONTROL",control_key:"BS_LIABILITIES_EQUITY",reported_amount:"30",calculated_amount:"30"}
    ];
    async function bs(overrides={},lines=bsLines) {
      // Use a fresh BS job; never mutate the immutable P&L job identity.
      await query("UPDATE financial_sync_jobs SET status='RETRY_WAIT',lease_id=NULL,lease_expires_at=NULL WHERE id=$1",[job]);
      const bsJob=id();
      await insert("financial_sync_jobs",{...jobRow,id:bsJob,statement_type:"BALANCE_SHEET",request_key:crypto.randomBytes(32).toString("hex")});
      await publish({job_id:bsJob,statement_type:"BALANCE_SHEET",period_kind:"AS_OF",period_start:null,expected_line_count:lines.length,...overrides},lines);
    }
    await test("balanced native Balance Sheet with system equity",()=>bs());
    await test("Balance Sheet start must be NULL",()=>bs({period_start:"2026-09-01"}),/fin_snapshot_period_ck/);
    await test("Balance Sheet controls required",()=>bs({},bsLines.slice(0,3)),/accounting equation/);
    await test("Balance Sheet equation required",()=>bs({},bsLines.map(l=>l.line_key==="e"?{...l,reported_amount:"21"}:l)),/accounting equation/);
    await test("orphan line insertion rejected",()=>insert("financial_statement_lines",{
      snapshot_id:id(),organization_id:org,company_id:company,integration_id:integration,statement_type:"PROFIT_AND_LOSS",
      line_key:"orphan",source_path:"synthetic",source_name:"synthetic",...account
    }),/Lines must be inserted/);
    await test("request keys deduplicate",()=>freshJob({request_key:jobRow.request_key}),/fin_job_request_uq/);
    await test("per-attempt period deduplicates",async()=>{await publish();await publish();},/fin_snapshot_period_attempt_uq/);
    await test("stopped worker cannot publish",async()=>{
      await query("UPDATE financial_sync_jobs SET status='RETRY_WAIT',lease_id=NULL,lease_expires_at=NULL WHERE id=$1",[job]);
      await publish();
    },/lease is not valid/);
    await test("new generation fences original worker after reclamation",async()=>{
      await query("UPDATE financial_sync_jobs SET lease_generation=2,attempt_count=2,lease_id=$1 WHERE id=$2",[id(),job]);
      await publish();
    },/lease is not valid/);
    await test("published history does not prevent later membership revocation",async()=>{
      await publish();
      await query("DELETE FROM organization_memberships WHERE user_id=$1",[user]);
    });
    // Parent-only deferred sealing must not be bypassable by forcing it early
    // and then appending more lines in the same transaction.
    await test("early-seal bypass is rejected",async()=>{
      const snapshotId = await publish();
      await query("SET CONSTRAINTS ALL IMMEDIATE");
      await insert("financial_statement_lines",{
          snapshot_id:snapshotId,organization_id:org,company_id:company,integration_id:integration,
          statement_type:"PROFIT_AND_LOSS",line_key:"late",source_path:"synthetic",source_name:"synthetic",
          row_kind:"ACCOUNT",qbo_account_id:"late",section_code:"Income",reported_amount:"999"
      });
    },/cannot exceed its expected line count/);
    await test("extra lines rejected even while parent seal is deferred",()=>publish({expected_line_count:1}),
      /cannot exceed its expected line count/);
    assert.deepEqual(await catalog("public"),publicCatalog);
    assert.deepEqual(await rows("public",tables),publicRows);
    await query("ROLLBACK");
    assert.equal((await query("SELECT to_regnamespace($1) AS n",[schema])).rows[0].n,null);
    assert.deepEqual(await catalog("public"),publicCatalog);
    console.log(`PASS: ${passed} behavioral checks; disposable clone removed; public rows and original keys unchanged`);
  } finally {
    await db.query("ROLLBACK").catch(()=>{});
    await db.end();
  }
}
module.exports = { splitSql, APPROVED_SHA };
if (require.main === module) main().catch(e => {
  // No upstream rows, tokens, or connection strings in output.
  console.error("FAIL:", e.message);
  process.exitCode=1;
});
