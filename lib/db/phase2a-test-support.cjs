// Test-only helpers. No application imports; no production targets.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const crypto = require("node:crypto");
const { Client } = require("pg");
const { APPROVED_SHA, splitSql } = require("./phase2a-rehearsal.test.cjs");
const quote = s => { assert.match(s,/^[a-z_][a-z0-9_]*$/); return `"${s}"`; };
function approvedDDL() {
  assert.ok(process.argv.includes("--development-only"));
  assert.ok(process.argv.includes(`--approved-sha=${APPROVED_SHA}`));
  assert.notEqual(process.env.REPLIT_DEPLOYMENT,"1");
  assert.notEqual(process.env.NODE_ENV,"production");
  const text=fs.readFileSync("docs/sql/phase-2a-financial-statements.proposed.sql","utf8");
  assert.equal(crypto.createHash("sha256").update(text).digest("hex"),APPROVED_SHA);
  return splitSql(text).filter(s=>/^\s*CREATE\b/i.test(s.replace(/--[^\n]*/g,"")));
}
async function client(schema) {
  const db=new Client({connectionString:process.env.DATABASE_URL});
  db.on("error",()=>{}); // Deliberate backend termination is tested.
  await db.connect();
  await db.query("SET statement_timeout='10s'; SET lock_timeout='300ms'; SET TIME ZONE 'UTC'");
  if(schema) await db.query(`SET search_path=${quote(schema)},pg_catalog,public`);
  return db;
}
async function cloneEmpty(db,schema,ddl) {
  await db.query(`CREATE SCHEMA ${quote(schema)}`);
  const tables=(await db.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows;
  assert.ok(!tables.some(t=>t.tablename==="financial_statement_snapshots"));
  for(const t of tables) await db.query(`CREATE TABLE ${quote(schema)}.${quote(t.tablename)} (LIKE public.${quote(t.tablename)} INCLUDING ALL)`);
  const fks=(await db.query(`SELECT t.relname,c.conname,pg_get_constraintdef(c.oid) AS definition
    FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname='public' AND c.contype='f' ORDER BY t.relname,c.conname`)).rows;
  for(const fk of fks) {
    const definition=fk.definition.replace(/REFERENCES (?:public\.)?("?)([a-z_][a-z_0-9]*)\1\(/g,
      (_,q,name)=>`REFERENCES ${quote(schema)}.${quote(name)}(`);
    await db.query(`ALTER TABLE ${quote(schema)}.${quote(fk.relname)} ADD CONSTRAINT ${quote(fk.conname)} ${definition}`);
  }
  for(const statement of ddl) await db.query(statement
    .replace(/\bpublic\.(?!integration_provider\b|statement_report_type\b)/g,`${schema}.`)
    .replace(/search_path = pg_catalog, public/g,`search_path = pg_catalog, ${schema}`));
}
async function fingerprint(db) {
  const tables=(await db.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows;
  const data={};
  for(const t of tables) data[t.tablename]=(await db.query(`SELECT count(*)::text AS count,
    md5(coalesce(string_agg(row_to_json(t)::text,'|' ORDER BY row_to_json(t)::text),'')) AS hash
    FROM public.${quote(t.tablename)} t`)).rows[0];
  const keys=(await db.query(`SELECT c.oid,c.conrelid,c.conname,c.conkey,c.confrelid,c.confkey,c.convalidated
    FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname='public' ORDER BY c.oid`)).rows;
  const indexes=(await db.query(`SELECT i.indexrelid,i.indrelid,i.indkey::text,i.indisvalid,i.indisready,pg_get_indexdef(i.indexrelid)
    FROM pg_index i JOIN pg_class c ON c.oid=i.indrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' ORDER BY i.indexrelid`)).rows;
  return {data,keys,indexes};
}
async function insert(db,schema,table,values) {
  const keys=Object.keys(values);
  return db.query(`INSERT INTO ${quote(schema)}.${quote(table)}(${keys.map(quote).join(",")})
    VALUES(${keys.map((_,i)=>"$"+(i+1)).join(",")})`,Object.values(values));
}
async function fixtures(db,schema) {
  const id=()=>crypto.randomUUID();
  const f={schema,org:id(),user:id(),company:id(),integration:id(),run:id(),job:id(),lease:id(),generation:"1",attempt:1,realm:"rehearsal-"+id()};
  f.source=crypto.createHash("sha256").update(f.realm).digest("hex");
  await insert(db,schema,"organizations",{id:f.org,name:"synthetic"});
  await insert(db,schema,"users",{id:f.user,clerk_id:"synthetic-"+id()});
  await insert(db,schema,"organization_memberships",{organization_id:f.org,user_id:f.user,role:"OWNER"});
  await insert(db,schema,"companies",{id:f.company,organization_id:f.org,name:"synthetic"});
  await insert(db,schema,"integrations",{id:f.integration,company_id:f.company,provider:"QUICKBOOKS_ONLINE",name:"synthetic"});
  await insert(db,schema,"qbo_connections",{company_id:f.company,integration_id:f.integration,realm_id:f.realm,
    encrypted_access_token:"synthetic-not-a-token",encrypted_refresh_token:"synthetic-not-a-token",
    access_token_expires_at:"2199-01-01",refresh_token_expires_at:"2199-01-01"});
  await insert(db,schema,"sync_runs",{id:f.run,company_id:f.company,integration_id:f.integration,
    sync_type:"QBO_FINANCIAL_STATEMENTS",initiated_by_user_id:f.user});
  await insert(db,schema,"financial_sync_jobs",{id:f.job,batch_id:id(),organization_id:f.org,company_id:f.company,
    integration_id:f.integration,source_identity:f.source,statement_type:"PROFIT_AND_LOSS",reporting_month:"2026-09-01",
    accounting_basis:"Accrual",requested_by_user_id:f.user,trigger_kind:"MANUAL",request_key:crypto.randomBytes(32).toString("hex"),
    status:"RUNNING",attempt_count:1,lease_id:f.lease,lease_generation:"1",lease_expires_at:"2199-01-01",started_at:"2026-10-01"});
  f.snapshot=(overrides={})=>({
    id:id(),organization_id:f.org,company_id:f.company,integration_id:f.integration,source_identity:f.source,
    job_id:f.job,job_attempt:f.attempt,lease_id:f.lease,lease_generation:f.generation,sync_run_id:f.run,
    statement_type:"PROFIT_AND_LOSS",requested_month:"2026-09-01",period_kind:"MONTHLY",
    period_month:"2026-08-01",period_start:"2026-08-01",period_end:"2026-08-31",accounting_basis:"Accrual",
    currency:"USD",fiscal_year_start_month:1,source_generated_at:"2026-10-01",captured_at:"2026-10-01",
    parser_version:"rehearsal",quality_status:"NO_ACTIVITY",no_report_data:true,source_report:"{}",expected_line_count:0,...overrides
  });
  f.publish=(db,overrides)=>insert(db,schema,"financial_statement_snapshots",f.snapshot(overrides));
  return f;
}
module.exports={quote,approvedDDL,client,cloneEmpty,fingerprint,insert,fixtures};
