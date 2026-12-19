// Explicitly approved, development-only, disposable-schema rehearsal.
// Never imported by application startup/build or any migration runner.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const H = require("./development/statement-rehearsal-helpers.cjs");
const approvedHash = "bd40ba28a7b9455fb8ba2eb968db54d2a684d4f435a313f97524e7133743f119";
const schema = "statement_rehearsal_" + randomUUID().replaceAll("-", "");
const ns = H.quote(schema);
const results = [];
let client, peer, f, metadata, publicBefore, baseline;
const table = name => ns + "." + H.quote(name);
const add = (name,row,suffix) => H.insert(client,schema,name,row,suffix);
async function state(namespace) {
  // PostgreSQL deparses types/defaults/FKs relative to search_path. Normalize
  // before comparing catalogs across transaction boundaries.
  await client.query("SET LOCAL search_path=pg_catalog");
  return (await client.query(H.stateSql(metadata.tables,namespace))).rows[0].state;
}
async function reject(action, code, message) {
  await client.query("SAVEPOINT rejection");
  let error;
  try { await action(); } catch (e) { error = e; }
  await client.query("ROLLBACK TO SAVEPOINT rejection");
  await client.query("RELEASE SAVEPOINT rejection");
  assert.ok(error, "Expected database rejection");
  if (code) assert.equal(error.code,code);
  if (message) assert.match(error.message,message);
}
async function seal() {
  await client.query("SET CONSTRAINTS ALL IMMEDIATE");
  await client.query("SET CONSTRAINTS ALL DEFERRED");
}
async function test(name, action) {
  await client.query("BEGIN");
  try {
    await action();
    results.push({name,passed:true});
    console.info("PASS:",name);
  } catch (error) {
    results.push({name,passed:false,code:error.code ?? "ASSERTION",message:error.message});
    console.info("FAIL:",name, error.code ?? "ASSERTION", error.message);
  } finally {
    await client.query("ROLLBACK");
  }
}
function jobRow(overrides={}) {
  return {
    id:randomUUID(),batch_id:randomUUID(),organization_id:f.org,company_id:f.company,
    integration_id:f.integration,source_identity:f.source,statement_type:"PROFIT_AND_LOSS",
    reporting_month:"2026-09-01",requested_by_user_id:f.owner,trigger_kind:"MANUAL",
    request_key:H.hash(randomUUID()),status:"RUNNING",accounting_basis:"Accrual",
    attempt_count:1,lease_id:randomUUID(),lease_generation:1,
    lease_expires_at:"2099-01-01",started_at:"2026-10-01",...overrides,
  };
}
async function job(overrides={}) {
  const j=jobRow(overrides); await add("financial_sync_jobs",j);
  j.run=randomUUID();
  await add("sync_runs",{id:j.run,company_id:j.company_id,integration_id:j.integration_id,
    initiated_by_user_id:j.requested_by_user_id,sync_type:"QBO_FINANCIAL_STATEMENTS"});
  return j;
}
function snapshotRow(j,overrides={}) {
  return {
    id:randomUUID(),organization_id:j.organization_id,company_id:j.company_id,
    integration_id:j.integration_id,source_identity:j.source_identity,job_id:j.id,
    job_attempt:j.attempt_count,lease_id:j.lease_id,lease_generation:j.lease_generation,
    sync_run_id:j.run,statement_type:j.statement_type,requested_month:j.reporting_month,
    period_kind:j.statement_type==="BALANCE_SHEET"?"AS_OF":"MONTHLY",
    period_month:"2026-09-01",period_start:j.statement_type==="BALANCE_SHEET"?null:"2026-09-01",
    period_end:"2026-09-30",accounting_basis:j.accounting_basis,currency:"USD",
    fiscal_year_start_month:4,source_generated_at:"2026-10-01",captured_at:"2026-10-01",
    parser_version:"rehearsal-fixture",quality_status:"RECONCILED",
    source_report:'{"Header":{"ReportName":"Synthetic"},"exactNumber":1000000000000000.12345678}',
    expected_line_count:3,...overrides,
  };
}
async function snapshot(j,overrides={}) {
  const s=snapshotRow(j,overrides); await add("financial_statement_snapshots",s); return s;
}
async function line(s,overrides={}) {
  return add("financial_statement_lines",{
    id:randomUUID(),snapshot_id:s.id,organization_id:s.organization_id,company_id:s.company_id,
    integration_id:s.integration_id,statement_type:s.statement_type,line_key:randomUUID(),
    source_path:"/Rows/Row/0",source_name:"Synthetic native row",row_kind:"ACCOUNT",
    qbo_account_id:randomUUID(),section_code:"Income",reported_amount:"100",...overrides,
  });
}
async function pl(s) {
  await line(s,{qbo_account_id:"income",section_code:"Income",reported_amount:"100"});
  await line(s,{qbo_account_id:"expense",section_code:"Expenses",reported_amount:"30"});
  await line(s,{row_kind:"CONTROL",qbo_account_id:null,section_code:null,
    control_key:"PL_NET_INCOME",reported_amount:"70",calculated_amount:"70"});
}
async function finish(j) {
  await client.query(`UPDATE ${table("financial_sync_jobs")} SET status='SUCCEEDED',
    lease_id=NULL,lease_expires_at=NULL,finished_at=clock_timestamp() WHERE id=$1`,[j.id]);
}
async function run() {
  assert.notEqual(process.env.NODE_ENV,"production","Never run against production");
  assert.ok(process.argv.includes("--approved-rehearsal"),"Explicit rehearsal approval required");
  const source=readFileSync(resolve(__dirname,"../../docs/sql/phase-2a-financial-statements.proposed.sql"),"utf8");
  assert.equal(H.hash(source),approvedHash,"Proposal changed: obtain fresh approval");
  const all=H.splitSql(source);
  assert.equal(all.length,35); assert.equal(all[0],"BEGIN;");
  assert.match(all[3],/^DO \$proposal_only\$/);
  assert.equal(all.at(-1),"ROLLBACK;");
  // Only the approved DDL body, rewritten into this disposable namespace.
  const ddl=all.slice(4,-1).map(s=>s.replace(/\bpublic\b/g,ns));
  assert.equal(ddl.length,30);
  assert.ok(ddl.every(s=>/^CREATE (?:DOMAIN|TABLE|(?:UNIQUE )?INDEX|FUNCTION|(?:CONSTRAINT )?TRIGGER)\b/.test(s)));
  client=new Client({connectionString:process.env.DATABASE_URL});
  peer=new Client({connectionString:process.env.DATABASE_URL});
  await client.connect(); await peer.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    await client.query("SET LOCAL statement_timeout='120s'; SET LOCAL lock_timeout='5s'");
    metadata=await H.catalog(client);
    for (const name of ["financial_sync_jobs","financial_sync_schedules","financial_statement_snapshots","financial_statement_lines"]) {
      assert.ok(!metadata.tables.some(t=>t.name===name),"Proposal already exists in application schema");
    }
    publicBefore=await state("public");
    await H.clone(client,metadata,schema);
    assert.deepEqual((await state(schema)).data,publicBefore.data,"Server-side clone differs from source");
    f=await H.fixtures(client,schema);
    baseline=await state(schema);
    await reject(()=>client.query(all[3]),"P0001",/REVIEW ONLY/);
    results.push({name:"review-only execution blocker",passed:true});
    const beforeSql=H.stateSql(metadata.tables,schema);
    const newNames="'financial_sync_jobs','financial_sync_schedules','financial_statement_snapshots','financial_statement_lines'";
    // Each deliberate failure occurs in a PostgreSQL subtransaction. Verify
    // legacy row fingerprints and actual key/index OIDs after EVERY statement.
    await client.query(`DO $rehearsal$
      DECLARE steps jsonb:=${H.literal(JSON.stringify(ddl))}::jsonb;
        original jsonb:=(${beforeSql}); prefix integer; i integer;
      BEGIN
        FOR prefix IN 0..jsonb_array_length(steps) LOOP
          BEGIN
            IF prefix>0 THEN FOR i IN 0..prefix-1 LOOP
              EXECUTE steps->>i;
              IF (${beforeSql}) IS DISTINCT FROM original THEN
                RAISE EXCEPTION 'Legacy rows, columns, keys or indexes changed';
              END IF;
            END LOOP; END IF;
            RAISE EXCEPTION USING ERRCODE='ZX001',MESSAGE='Injected interruption';
          EXCEPTION WHEN SQLSTATE 'ZX001' THEN
            IF (${beforeSql}) IS DISTINCT FROM original OR EXISTS(
              SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
              WHERE n.nspname=${H.literal(schema)} AND c.relname IN (${newNames}))
              OR EXISTS(SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
                WHERE n.nspname=${H.literal(schema)}
                  AND t.typname IN ('financial_source_amount','financial_calculated_amount'))
              OR EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
                WHERE n.nspname=${H.literal(schema)} AND p.proname LIKE 'financial_%')
            THEN RAISE EXCEPTION 'Interrupted migration failed rollback'; END IF;
          END;
        END LOOP;
      END $rehearsal$`);
    console.info("PASS: 31 interruption boundaries; legacy fingerprints/key/index OIDs preserved at every step");
    results.push({name:"31 prefix rollbacks and per-statement legacy preservation",passed:true});
    for (const sql of ddl) {
      await client.query(sql);
      assert.deepEqual(await state(schema),baseline);
    }
    const integrity=await client.query(`SELECT
      (SELECT count(*) FROM pg_constraint p JOIN pg_namespace n ON n.oid=p.connamespace
        WHERE n.nspname=$1 AND NOT p.convalidated) AS invalid_constraints,
      (SELECT count(*) FROM pg_index i JOIN pg_class c ON c.oid=i.indrelid
        JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1
        AND (NOT i.indisvalid OR NOT i.indisready)) AS invalid_indexes,
      (SELECT count(*) FROM pg_constraint p JOIN pg_namespace n ON n.oid=p.connamespace
        JOIN pg_class target ON target.oid=p.confrelid JOIN pg_namespace tn ON tn.oid=target.relnamespace
        WHERE n.nspname=$1 AND p.contype='f' AND tn.nspname<>$1) AS external_fks,
      (SELECT count(*) FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid
        JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_type t ON t.oid=a.atttypid
        JOIN pg_namespace tn ON tn.oid=t.typnamespace
        WHERE n.nspname=$1 AND a.attnum>0 AND NOT a.attisdropped AND tn.nspname='public') AS external_types`,
      [schema]);
    assert.ok(Object.values(integrity.rows[0]).every(v=>Number(v)===0));
    await client.query("COMMIT"); // Disposable clone only, for actual cross-transaction tests.
    results.push({name:"DDL compilation, additive installation and clone dependency isolation",passed:true});

    await test("exact domains reject rounding, overflow and nonfinite amounts",async()=>{
      const sql=`SELECT $1::${ns}.financial_source_amount::text AS amount`;
      assert.equal((await client.query(sql,["1000000000000000.12345678"])).rows[0].amount,"1000000000000000.12345678");
      for (const value of ["1.123456789","10000000000000000","NaN","Infinity","-Infinity"]) {
        await reject(()=>client.query(sql,[value]),"23514");
      }
    });
    await test("job/schedule ownership, provider discriminator, idempotency and disabled schedules",async()=>{
      const q=jobRow({status:"QUEUED",lease_id:null,lease_expires_at:null});
      await add("financial_sync_jobs",q);
      await reject(()=>add("financial_sync_jobs",{...q,id:randomUUID()}),"23505");
      await reject(()=>add("financial_sync_jobs",{...q,id:randomUUID(),request_key:H.hash(randomUUID()),organization_id:f.foreignOrg}),"23503");
      await reject(()=>add("financial_sync_jobs",{...q,id:randomUUID(),request_key:H.hash(randomUUID()),integration_id:f.siblingIntegration}),"23503");
      const schedule={id:randomUUID(),organization_id:f.org,company_id:f.company,
        integration_id:f.integration,source_identity:f.source,statement_type:"PROFIT_AND_LOSS",
        authorized_by_user_id:f.owner};
      const row=(await add("financial_sync_schedules",schedule,"RETURNING enabled")).rows[0];
      assert.equal(row.enabled,false);
      await reject(()=>add("financial_sync_schedules",{...schedule,id:randomUUID(),enabled:true}),"23514");
      await reject(()=>add("financial_sync_schedules",{...schedule,id:randomUUID(),provider:"OTHER"}),"23514");
      const scheduled={...q,id:randomUUID(),request_key:H.hash(randomUUID()),trigger_kind:"SCHEDULED",
        schedule_id:schedule.id,scheduled_for_month:"2026-10-01"};
      await add("financial_sync_jobs",scheduled);
      await reject(()=>add("financial_sync_jobs",{...scheduled,id:randomUUID(),request_key:H.hash(randomUUID()),
        scheduled_for_month:"2026-11-01",requested_by_user_id:f.admin}),"23503");
      await reject(()=>add("financial_sync_jobs",{...scheduled,id:randomUUID(),request_key:H.hash(randomUUID())}),"23505");
    });
    await test("monthly, comparative and fiscal-YTD P&L; exact native control arithmetic",async()=>{
      const j=await job();
      for (const overrides of [{},{period_month:"2026-08-01",period_start:"2026-08-01",period_end:"2026-08-31"},
        {period_month:"2025-09-01",period_start:"2025-09-01",period_end:"2025-09-30"},
        {period_kind:"FISCAL_YTD",period_start:"2026-04-01"}]) {
        await pl(await snapshot(j,overrides));
      }
      await seal();
      const rows=await client.query(`SELECT difference=0 AS exact FROM ${table("financial_statement_lines")} WHERE row_kind='CONTROL'`);
      assert.ok(rows.rows.every(r=>r.exact));
    });
    await test("separate Companies, Cash/Accrual, currencies and historical revisions",async()=>{
      const j=await job(); await pl(await snapshot(j)); await finish(j);
      const j2=await job({company_id:f.sibling,integration_id:f.siblingIntegration,
        source_identity:f.siblingSource,accounting_basis:"Cash"});
      await pl(await snapshot(j2,{currency:"CAD"})); await finish(j2);
      const revision=await job(); await pl(await snapshot(revision)); await seal();
      const r=await client.query(`SELECT count(DISTINCT id) AS n FROM ${table("financial_statement_snapshots")}`);
      assert.equal(Number(r.rows[0].n),3);
    });
    await test("month-end Balance Sheet with native system equity and balanced controls",async()=>{
      const s=await snapshot(await job({statement_type:"BALANCE_SHEET"}),{expected_line_count:6});
      for (const [section,amount] of [["Assets","100"],["Liabilities","30"],["Equity","60"]]) {
        await line(s,{section_code:section,reported_amount:amount});
      }
      await line(s,{row_kind:"SYSTEM",qbo_account_id:null,section_code:"Equity",reported_amount:"10"});
      for (const key of ["BS_TOTAL_ASSETS","BS_LIABILITIES_EQUITY"]) {
        await line(s,{row_kind:"CONTROL",qbo_account_id:null,section_code:null,
          control_key:key,reported_amount:"100",calculated_amount:"100"});
      }
      await seal();
      await reject(()=>line(s,{row_kind:"SYSTEM",qbo_account_id:null,section_code:null}),"23514");
    });
    await test("period and quality metadata reject invalid or invented supported headers",async()=>{
      const j=await job();
      for (const patch of [{period_start:null},{period_end:"2026-09-29"},{period_kind:"AS_OF"},
        {period_kind:"FISCAL_YTD",period_start:"2026-01-01"},{currency:null},{source_generated_at:null}]) {
        await reject(()=>snapshot(j,patch),"23514");
      }
      const unsupported=await snapshot(j,{quality_status:"UNSUPPORTED",currency:null,
        source_generated_at:null,expected_line_count:0});
      assert.ok(unsupported.id); await seal();
    });
    await test("no-activity is distinct from native reconciled zero; nonzero activity is rejected",async()=>{
      const j=await job();
      await snapshot(j,{quality_status:"NO_ACTIVITY",no_report_data:true,expected_line_count:0});
      await seal(); await finish(j);
      const bad=await snapshot(await job(),{quality_status:"NO_ACTIVITY",no_report_data:true,expected_line_count:1});
      await line(bad);
      await reject(seal,"P0001",/monetary activity/);
    });
    await test("incomplete lines, mismatched controls and duplicate accounts/controls cannot seal",async()=>{
      const s=await snapshot(await job());
      await reject(seal,"P0001",/incomplete/);
      await pl(s); await seal();
      await reject(()=>line(s,{qbo_account_id:"income"}),"23505");
      await reject(()=>line(s,{row_kind:"CONTROL",qbo_account_id:null,section_code:null,
        control_key:"PL_NET_INCOME",reported_amount:"70",calculated_amount:"70"}),"23505");
      await finish({id:s.job_id});
      const bad=await snapshot(await job());
      await line(bad,{reported_amount:"100"});
      await line(bad,{section_code:"Expenses",reported_amount:"30"});
      await line(bad,{row_kind:"CONTROL",qbo_account_id:null,section_code:null,
        control_key:"PL_NET_INCOME",reported_amount:"71",calculated_amount:"70"});
      await reject(seal,"P0001",/mismatched controls/);
    });
    await test("wrong-firm line scope and wrong execution run are rejected",async()=>{
      const j=await job(), s=await snapshot(j);
      await reject(()=>line(s,{organization_id:f.foreignOrg}),"23503");
      await reject(()=>snapshot(j,{sync_run_id:randomUUID()}),"P0001",/execution run/);
      await pl(s); await seal();
    });
    await test("membership revocation, stale lease, expiry and changed realm block publication",async()=>{
      const j=await job();
      await reject(()=>snapshot(j,{lease_id:randomUUID()}),"P0001",/lease/);
      await client.query(`UPDATE ${table("financial_sync_jobs")} SET lease_expires_at='2000-01-01' WHERE id=$1`,[j.id]);
      await reject(()=>snapshot(j),"P0001",/lease/);
      await client.query(`UPDATE ${table("financial_sync_jobs")} SET lease_expires_at='2099-01-01' WHERE id=$1`,[j.id]);
      await client.query(`UPDATE ${table("organization_memberships")} SET role='MEMBER' WHERE user_id=$1 AND organization_id=$2`,[f.owner,f.org]);
      await reject(()=>snapshot(j),"P0001",/not authorized/);
      await client.query(`UPDATE ${table("organization_memberships")} SET role='OWNER' WHERE user_id=$1 AND organization_id=$2`,[f.owner,f.org]);
      await client.query(`UPDATE ${table("qbo_connections")} SET realm_id=$1 WHERE company_id=$2`,["changed-"+randomUUID(),f.company]);
      await reject(()=>snapshot(j),"P0001",/source identity/);
    });
    await test("job source/basis pins and monotonic lease generation are enforced",async()=>{
      const j=await job();
      for (const change of ["source_identity=repeat('a',64)","accounting_basis='Cash'","lease_generation=0","attempt_count=0"]) {
        await reject(()=>client.query(`UPDATE ${table("financial_sync_jobs")} SET ${change} WHERE id=$1`,[j.id]),"P0001");
      }
    });
    await test("snapshot/line update and delete are forbidden",async()=>{
      const s=await snapshot(await job()); await pl(s); await seal();
      for (const sql of [
        `UPDATE ${table("financial_statement_snapshots")} SET parser_version='changed' WHERE id=$1`,
        `DELETE FROM ${table("financial_statement_snapshots")} WHERE id=$1`,
        `UPDATE ${table("financial_statement_lines")} SET reported_amount=0 WHERE snapshot_id=$1`,
        `DELETE FROM ${table("financial_statement_lines")} WHERE snapshot_id=$1`]) {
        await reject(()=>client.query(sql,[s.id]),"P0001",/append-only/);
      }
    });
    await test("hash/ingest identity are DB-owned and committed history rejects later transaction inserts",async()=>{
      const j=await job(),s=await snapshot(j,{source_payload_sha256:"0".repeat(64),ingest_xid:"1"});
      await pl(s); await seal(); await finish(j);
      const value=await client.query(`SELECT source_payload_sha256=encode(sha256(convert_to(source_report::text,'UTF8')),'hex') AS hash_ok,
        ingest_xid=pg_current_xact_id() AS xid_ok FROM ${table("financial_statement_snapshots")} WHERE id=$1`,[s.id]);
      assert.deepEqual(value.rows[0],{hash_ok:true,xid_ok:true});
      await client.query("COMMIT; BEGIN");
      await reject(()=>line(s),"P0001",/one transaction/);
    });
    await test("publication locks coordinate with revocation, refresh and competing workers",async()=>{
      const j=await job(); await client.query("COMMIT; BEGIN");
      const s=await snapshot(j); await pl(s);
      for (const [sql,params] of [
        [`UPDATE ${table("organization_memberships")} SET role='MEMBER' WHERE user_id=$1 AND organization_id=$2`,[f.owner,f.org]],
        [`UPDATE ${table("qbo_connections")} SET status='reconnect_required' WHERE company_id=$1`,[f.company]],
        [`UPDATE ${table("financial_sync_jobs")} SET lease_generation=lease_generation+1 WHERE id=$1`,[j.id]]]) {
        await peer.query("BEGIN; SET LOCAL lock_timeout='150ms'");
        try { await assert.rejects(()=>peer.query(sql,params),e=>e.code==="55P03"); }
        finally { await peer.query("ROLLBACK"); }
      }
      await peer.query("BEGIN");
      try {
        const lock=await peer.query("SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS acquired",[f.realm]);
        assert.equal(lock.rows[0].acquired,false);
        const claimed=await peer.query(`SELECT id FROM ${table("financial_sync_jobs")} WHERE id=$1 FOR UPDATE SKIP LOCKED`,[j.id]);
        assert.equal(claimed.rowCount,0);
      } finally { await peer.query("ROLLBACK"); }
      await finish(j); await seal(); await client.query("COMMIT; BEGIN");
    });
    await test("early constraint flush must not allow an extra line to commit afterwards",async()=>{
      const j=await job(),s=await snapshot(j);
      await pl(s); await seal();
      await line(s,{section_code:"Income",reported_amount:"999"});
      await finish(j);
      // A passing guard must reject COMMIT, not merely promise parser behavior.
      let blocked=false;
      try { await client.query("COMMIT"); } catch { blocked=true; }
      assert.equal(blocked,true,"Extra line committed after SET CONSTRAINTS; snapshot seal was not re-queued");
    });
    await client.query("BEGIN READ ONLY");
    assert.deepEqual(await state("public"),publicBefore,"Application schema/rows changed during rehearsal");
    await client.query("ROLLBACK");
    results.push({name:"application rows/columns/key/index OIDs unchanged",passed:true});
  } finally {
    try { await client.query("ROLLBACK"); } catch {}
    try { await peer.query("ROLLBACK"); } catch {}
    // Only this invocation's validated disposable namespace can be removed.
    assert.match(schema,/^statement_rehearsal_[0-9a-f]{32}$/);
    await client.query(`DROP SCHEMA IF EXISTS ${ns} CASCADE`);
    const remaining=await client.query("SELECT 1 FROM pg_namespace WHERE nspname=$1",[schema]);
    assert.equal(remaining.rowCount,0);
    console.info("PASS: disposable clone removed; no application migration applied");
    await peer.end(); await client.end();
  }
  console.info("SUMMARY",JSON.stringify({approvedHash,baselineTables:metadata.tables.length,
    ddlStatements:30,rollbackBoundaries:31,passed:results.filter(r=>r.passed).length,
    failed:results.filter(r=>!r.passed).length,findings:results.filter(r=>!r.passed),
    applicationUntouched:true,cloneRemoved:true}));
  if (results.some(r=>!r.passed)) process.exitCode=1;
}
if (require.main===module) run().catch(error=>{
  console.error("REHEARSAL STOPPED:",error.code??"ASSERTION",error.message);
  process.exitCode=1;
});
