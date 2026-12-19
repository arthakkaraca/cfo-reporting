// Committed SYNTHETIC fixtures only, confined to one randomly named test schema.
const assert=require("node:assert/strict");
const crypto=require("node:crypto");
const {quote,approvedDDL,client,cloneEmpty,fingerprint,insert,fixtures}=require("./phase2a-test-support.cjs");
async function main(){
  const ddl=approvedDDL();
  const schema="financial_race_"+crypto.randomBytes(6).toString("hex");
  const admin=await client(),a=await client(),b=await client();
  let created=false,passed=0;
  const before=await fingerprint(admin);
  const rollback=async()=>{await a.query("ROLLBACK");await b.query("ROLLBACK");};
  const check=async(name,fn)=>{try{await fn();console.log(`PASS ${++passed}: ${name}`);}finally{await rollback();}};
  const reject=async(p,regex)=>{let e;try{await p;}catch(error){e=error;}assert.ok(e,"Expected rejection");assert.match(e.message,regex);};
  try{
    await admin.query("BEGIN");
    await cloneEmpty(admin,schema,ddl);
    const f=await fixtures(admin,schema);
    await admin.query("COMMIT");
    created=true;
    for(const db of [a,b,admin])await db.query(`SET search_path=${quote(schema)},pg_catalog,public`);
    const saved=f.snapshot({period_month:"2026-09-01",period_start:"2026-09-01",period_end:"2026-09-30"});
    await a.query("BEGIN");await insert(a,schema,"financial_statement_snapshots",saved);await a.query("COMMIT");
    await check("committed history rejects later-transaction lines",async()=>{
      await a.query("BEGIN");
      await reject(insert(a,schema,"financial_statement_lines",{
        snapshot_id:saved.id,organization_id:f.org,company_id:f.company,integration_id:f.integration,
        statement_type:"PROFIT_AND_LOSS",line_key:"late",source_path:"synthetic",source_name:"synthetic",
        row_kind:"ACCOUNT",qbo_account_id:"late",section_code:"Income",reported_amount:"1"
      }),/Lines must be inserted/);
    });
    await check("commit rejects incomplete deferred snapshot and keeps older history",async()=>{
      await a.query("BEGIN");await f.publish(a,{expected_line_count:1});
      await reject(a.query("COMMIT"),/line count is incomplete/);
      assert.equal((await b.query("SELECT count(*)::text AS n FROM financial_statement_snapshots")).rows[0].n,"1");
    });
    await check("realm lock contention fails fast",async()=>{
      await b.query("BEGIN");await b.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[f.realm]);
      await a.query("BEGIN");await reject(f.publish(a),/source is busy/);
    });
    await check("publication locks membership against simultaneous downgrade",async()=>{
      await a.query("BEGIN");await f.publish(a);
      await b.query("BEGIN");await reject(b.query("UPDATE organization_memberships SET role='MEMBER' WHERE user_id=$1",[f.user]),/lock timeout/);
    });
    await check("publication locks membership against simultaneous deletion",async()=>{
      await a.query("BEGIN");await f.publish(a);
      await b.query("BEGIN");await reject(b.query("DELETE FROM organization_memberships WHERE user_id=$1",[f.user]),/lock timeout/);
    });
    await check("committed revocation is seen by next publication",async()=>{
      await b.query("UPDATE organization_memberships SET role='MEMBER' WHERE user_id=$1",[f.user]);
      await a.query("BEGIN");await reject(f.publish(a),/not authorized/);await a.query("ROLLBACK");
      await b.query("UPDATE organization_memberships SET role='OWNER' WHERE user_id=$1",[f.user]);
    });
    await check("lease reclamation waits for publisher job-row lock",async()=>{
      await a.query("BEGIN");await f.publish(a);
      await b.query("BEGIN");await reject(b.query("UPDATE financial_sync_jobs SET lease_generation=lease_generation+1 WHERE id=$1",[f.job]),/lock timeout/);
    });
    await check("committed lease reclamation rejects original worker",async()=>{
      const original={lease_id:f.lease,lease_generation:f.generation,job_attempt:f.attempt};
      f.lease=crypto.randomUUID();f.generation="2";f.attempt=2;
      await b.query("UPDATE financial_sync_jobs SET lease_generation=2,attempt_count=2,lease_id=$1 WHERE id=$2",[f.lease,f.job]);
      await a.query("BEGIN");await reject(f.publish(a,original),/lease is not valid/);
    });
    await check("publication locks QBO row and realm against reconnect",async()=>{
      await a.query("BEGIN");await f.publish(a);await b.query("BEGIN");
      assert.equal((await b.query("SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS locked",[f.realm])).rows[0].locked,false);
      await reject(b.query("UPDATE qbo_connections SET realm_id='synthetic-changed' WHERE company_id=$1",[f.company]),/lock timeout/);
    });
    await check("reconnect committed before publication invalidates pinned source",async()=>{
      await b.query("UPDATE qbo_connections SET realm_id='synthetic-changed' WHERE company_id=$1",[f.company]);
      await a.query("BEGIN");await reject(f.publish(a),/source identity changed/);await a.query("ROLLBACK");
      await b.query("UPDATE qbo_connections SET realm_id=$1 WHERE company_id=$2",[f.realm,f.company]);
    });
    await check("lease expiry during membership wait is rechecked",async()=>{
      await b.query("UPDATE financial_sync_jobs SET lease_expires_at=clock_timestamp()+interval '1 second' WHERE id=$1",[f.job]);
      await b.query("BEGIN");await b.query("UPDATE organization_memberships SET role=role WHERE user_id=$1",[f.user]);
      await a.query("SET lock_timeout='3s'; BEGIN");
      const pending=f.publish(a).then(()=>null,e=>e);
      await b.query("SELECT pg_sleep(1.2)");await b.query("COMMIT");
      const error=await pending;assert.ok(error);assert.match(error.message,/source or lease changed/);
      await a.query("ROLLBACK; SET lock_timeout='300ms'");
      await b.query("UPDATE financial_sync_jobs SET lease_expires_at='2199-01-01' WHERE id=$1",[f.job]);
    });
    await check("backend interruption rolls back candidate publication",async()=>{
      const c=await client(schema);
      try{
        const pid=(await c.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
        await c.query("BEGIN");await f.publish(c);
        await admin.query("SELECT pg_terminate_backend($1)",[pid]);
        await reject(c.query("COMMIT"),/terminated|terminating|closed|not queryable|termination/);
        assert.equal((await b.query("SELECT count(*)::text AS n FROM financial_statement_snapshots")).rows[0].n,"1");
      }finally{await c.end().catch(()=>{});}
    });
    await check("backend interruption rolls back partial DDL",async()=>{
      const c=await client();
      const crashSchema="financial_crash_"+crypto.randomBytes(6).toString("hex");
      try{
        const pid=(await c.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
        await c.query("BEGIN");await cloneEmpty(c,crashSchema,ddl.slice(0,10));
        await admin.query("SELECT pg_terminate_backend($1)",[pid]);
        await reject(c.query("COMMIT"),/terminated|terminating|closed|not queryable|termination/);
        assert.equal((await admin.query("SELECT to_regnamespace($1) AS n",[crashSchema])).rows[0].n,null);
      }finally{await c.end().catch(()=>{});}
    });
    assert.deepEqual(await fingerprint(admin),before);
    console.log(`PASS: ${passed} cross-transaction/locking/interruption checks; public rows/keys/indexes unchanged`);
  }finally{
    await rollback().catch(()=>{});
    await admin.query("ROLLBACK").catch(()=>{});
    if(created)await admin.query(`DROP SCHEMA ${quote(schema)} CASCADE`);
    assert.equal((await admin.query("SELECT to_regnamespace($1) AS n",[schema])).rows[0].n,null);
    await Promise.all([admin.end(),a.end(),b.end()]);
  }
}
if(require.main===module)main().catch(e=>{console.error("FAIL:",e.message);process.exitCode=1;});
