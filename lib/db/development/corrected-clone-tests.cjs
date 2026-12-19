// Derive an isolated corrected-proposal runner without altering the earlier runner.
const assert = require("node:assert/strict");
function replaceOnce(text,from,to) {
  assert.equal(text.split(from).length,2,`Expected unique instrumentation anchor: ${from.slice(0,70)}`);
  return text.replace(from,to);
}
function instrument(source,{config,output,root,approvedHash,catalogOnly=false,edgeOnly=false}) {
  const path=require("node:path");
  let s=source;
  s=replaceOnce(s,'require("pg")',`require(${JSON.stringify(require.resolve("pg"))})`);
  s=replaceOnce(s,'require("./development/statement-rehearsal-helpers.cjs")',
    `require(${JSON.stringify(path.join(root,"lib/db/development/statement-rehearsal-helpers.cjs"))})`);
  s=replaceOnce(s,'const approvedHash = "bd40ba28a7b9455fb8ba2eb968db54d2a684d4f435a313f97524e7133743f119";',
    `const approvedHash = ${JSON.stringify(approvedHash)};`);
  s=replaceOnce(s,'resolve(__dirname,"../../docs/sql/phase-2a-financial-statements.proposed.sql")',
    JSON.stringify(path.join(root,"docs/sql/phase-2a-financial-statements.corrected.proposed.sql")));
  assert.equal(s.split("new Client({connectionString:process.env.DATABASE_URL})").length,3);
  s=s.replaceAll("new Client({connectionString:process.env.DATABASE_URL})",`new Client(${JSON.stringify(config)})`);
  assert(!s.includes("DATABASE_URL"));
  s=replaceOnce(s,'let client, peer, f, metadata, publicBefore, baseline;',`
let client, peer, f, metadata, publicBefore, baseline;
const fs=require("node:fs"), out=${JSON.stringify(output)}, catalogOnly=${JSON.stringify(catalogOnly)};
const databaseErrors=[], observations=[];
let activeTest="setup";
function capture(c) {
  const query=c.query.bind(c);
  c.query=async(...args)=>{
    try{return await query(...args);}catch(e){
      databaseErrors.push({test:activeTest,code:e.code,message:e.message,severity:e.severity,
        detail:e.detail,hint:e.hint,where:e.where,constraint:e.constraint,table:e.table,
        schema:e.schema,position:e.position,routine:e.routine});
      fs.writeFileSync(out+"/database-errors.json",JSON.stringify(databaseErrors,null,2));
      throw e;
    }
  };
}
`);
  s=replaceOnce(s,'await client.connect(); await peer.connect();',
    'await client.connect(); await peer.connect(); capture(client); capture(peer);');
  s=replaceOnce(s,'async function test(name, action) {',`async function test(name, action) {
    if(catalogOnly && !name.startsWith(${JSON.stringify(edgeOnly?"additional:":"six-column FK,")})) return;
    activeTest=name;`);
  s=replaceOnce(s,'async function line(s,overrides={}) {',`
const nextOrdinal=new Map();
async function line(s,overrides={}) {
  const ordinal=nextOrdinal.get(s.id)??0;
  // Failed insertions do not consume positions. Explicit ordinal tests do not
  // alter the automatic fixture counter.
  const result=await add("financial_statement_lines",{
    id:randomUUID(),snapshot_id:s.id,organization_id:s.organization_id,company_id:s.company_id,
    integration_id:s.integration_id,statement_type:s.statement_type,line_key:randomUUID(),
    source_path:"/Rows/Row/0",source_name:"Synthetic native row",row_kind:"ACCOUNT",
    qbo_account_id:randomUUID(),section_code:"Income",reported_amount:"100",
    line_ordinal:ordinal,snapshot_expected_line_count:s.expected_line_count,...overrides,
  });
  if(!Object.hasOwn(overrides,"line_ordinal")) nextOrdinal.set(s.id,ordinal+1);
  return result;
}
async function unusedLegacyLine(s,overrides={}) {`);
  // Keep duplicate-account/control and invalid-scope tests on existing legal
  // positions so the new range check does not mask the targeted constraint.
  s=replaceOnce(s,'line(s,{qbo_account_id:"income"})','line(s,{qbo_account_id:"income",line_ordinal:0})');
  s=replaceOnce(s,'control_key:"PL_NET_INCOME",reported_amount:"70",calculated_amount:"70"}),"23505");',
    'control_key:"PL_NET_INCOME",reported_amount:"70",calculated_amount:"70",line_ordinal:2}),"23505");');
  s=replaceOnce(s,'line(s,{organization_id:f.foreignOrg})','line(s,{organization_id:f.foreignOrg,line_ordinal:0})');
  s=replaceOnce(s,'line(s,{row_kind:"SYSTEM",qbo_account_id:null,section_code:null})',
    'line(s,{row_kind:"SYSTEM",qbo_account_id:null,section_code:null,line_ordinal:0})');
  s=replaceOnce(s,`await line(s,{section_code:"Income",reported_amount:"999"});
      await finish(j);
      // A passing guard must reject COMMIT, not merely promise parser behavior.
      let blocked=false;
      try { await client.query("COMMIT"); } catch { blocked=true; }
      assert.equal(blocked,true,"Extra line committed after SET CONSTRAINTS; snapshot seal was not re-queued");`,
    `await reject(()=>line(s,{section_code:"Income",reported_amount:"999"}),"23514");
      await finish(j); await client.query("COMMIT; BEGIN");
      assert.equal(Number((await client.query(\`SELECT count(*) AS n FROM \${table("financial_statement_lines")} WHERE snapshot_id=$1\`,[s.id])).rows[0].n),3);`);
  s=replaceOnce(s,'await client.query("BEGIN READ ONLY");',extraTests+'\n    await client.query("BEGIN READ ONLY");');
  if(catalogOnly) {
    const start=s.indexOf('    const beforeSql=H.stateSql(metadata.tables,schema);');
    const end=s.indexOf('    for (const sql of ddl) {',start);
    assert(start>0 && end>start);
    s=s.slice(0,start)+'    // Focused catalog verification: earlier prefix checks remain valid.\\n'.replace('\\n','\n')+s.slice(end);
    s=replaceOnce(s,'rollbackBoundaries:31','rollbackBoundaries:0');
  }
  s=replaceOnce(s,'console.info("SUMMARY",JSON.stringify({approvedHash,baselineTables:metadata.tables.length,',
    `fs.writeFileSync(out+"/results.json",JSON.stringify({results,observations,postgresErrors:databaseErrors.length},null,2));
  console.info("SUMMARY",JSON.stringify({approvedHash,baselineTables:metadata.tables.length,`);
  return s;
}

const extraTests = `
    await test("additional: native account/control/line-key indexes reject duplicates independently of ordinals",async()=>{
      const s=await snapshot(await job(),{quality_status:"UNRECONCILED",expected_line_count:4});
      await line(s,{line_ordinal:0,qbo_account_id:"native-account",line_key:"native-key"});
      await reject(()=>line(s,{line_ordinal:1,qbo_account_id:"native-account"}),"23505",/fin_line_account_uq/);
      await line(s,{line_ordinal:1,row_kind:"CONTROL",qbo_account_id:null,section_code:null,
        control_key:"PL_NET_INCOME",reported_amount:"100",calculated_amount:"100"});
      await reject(()=>line(s,{line_ordinal:2,row_kind:"CONTROL",qbo_account_id:null,section_code:null,
        control_key:"PL_NET_INCOME",reported_amount:"100",calculated_amount:"100"}),"23505",/fin_line_control_uq/);
      await reject(()=>line(s,{line_ordinal:2,line_key:"native-key"}),"23505",/fin_line_key_uq/);
      await line(s,{line_ordinal:2}); await line(s,{line_ordinal:3}); await seal();
    });
    await test("additional: arithmetic rejects wrong net income and an unbalanced Balance Sheet",async()=>{
      const j=await job(),s=await snapshot(j);
      await line(s,{reported_amount:"101"});
      await line(s,{section_code:"Expenses",reported_amount:"30"});
      await line(s,{row_kind:"CONTROL",qbo_account_id:null,section_code:null,control_key:"PL_NET_INCOME",
        reported_amount:"70",calculated_amount:"70"});
      await reject(seal,"P0001",/net-income control/);
      await client.query("ROLLBACK; BEGIN");
      const bs=await snapshot(await job({statement_type:"BALANCE_SHEET"}),{expected_line_count:5});
      for(const [section_code,reported_amount] of [["Assets","100"],["Liabilities","30"],["Equity","60"]]) {
        await line(bs,{section_code,reported_amount});
      }
      for(const control_key of ["BS_TOTAL_ASSETS","BS_LIABILITIES_EQUITY"]) {
        await line(bs,{row_kind:"CONTROL",qbo_account_id:null,section_code:null,control_key,
          reported_amount:"100",calculated_amount:"100"});
      }
      await reject(seal,"P0001",/Balance Sheet controls/);
    });
    await test("additional: ADMIN can publish, MEMBER cannot, foreign statement and count pins cannot cross parents",async()=>{
      const admin=await job({requested_by_user_id:f.admin}),s=await snapshot(admin); await pl(s); await seal(); await finish(admin);
      const member=await job({requested_by_user_id:f.member});
      await reject(()=>snapshot(member),"P0001",/not authorized/); await finish(member);
      const j=await job(),parent=await snapshot(j,{quality_status:"UNRECONCILED",expected_line_count:1});
      await reject(()=>line(parent,{statement_type:"BALANCE_SHEET",section_code:"Assets",line_ordinal:0}),"23503",/fin_line_parent_fk/);
      await line(parent,{line_ordinal:0}); await seal();
    });
    await test("additional: calculated domain rejects excess scale and NaN, precise control sums remain exact",async()=>{
      for(const value of ["0.000000001","1000000000000000000000000","NaN","Infinity","-Infinity"]) {
        await reject(()=>client.query(\`SELECT $1::\${ns}.financial_calculated_amount\`,[value]),"23514");
      }
      const s=await snapshot(await job());
      await line(s,{reported_amount:"1000000000000000.12345678"});
      await line(s,{section_code:"Expenses",reported_amount:"0.00000001"});
      await line(s,{row_kind:"CONTROL",qbo_account_id:null,section_code:null,control_key:"PL_NET_INCOME",
        reported_amount:"1000000000000000.12345677",calculated_amount:"1000000000000000.12345677"});
      await seal();
    });
    await test("ordinal bounds, nulls, forged counts and duplicate slots",async()=>{
      const s=await snapshot(await job(),{expected_line_count:3,quality_status:"UNRECONCILED"});
      for(const line_ordinal of [-1,3,100100]) {
        await reject(()=>line(s,{line_ordinal}),"23514");
      }
      await reject(()=>line(s,{line_ordinal:null}),"23502");
      await reject(()=>line(s,{line_ordinal:0,snapshot_expected_line_count:null}),"23502");
      await reject(()=>line(s,{line_ordinal:0,snapshot_expected_line_count:4}),"23503");
      await reject(()=>line(s,{line_ordinal:0,snapshot_expected_line_count:100101}),"23514");
      await reject(()=>line(s,{line_ordinal:0,snapshot_expected_line_count:0}),"23514");
      await line(s,{line_ordinal:2});
      await reject(()=>line(s,{line_ordinal:2}),"23505");
      await reject(seal,"P0001",/incomplete/);
      await line(s,{line_ordinal:0}); await line(s,{line_ordinal:1}); await seal();
    });
    await test("early flush protection for every quality status including zero-line evidence",async()=>{
      for(const quality_status of ["RECONCILED","NO_ACTIVITY","UNRECONCILED","UNSUPPORTED"]) {
        const j=await job();
        const s=await snapshot(j,{quality_status,no_report_data:quality_status==="NO_ACTIVITY",
          expected_line_count:quality_status==="RECONCILED"?3:0});
        if(quality_status==="RECONCILED") await pl(s);
        await seal();
        await reject(()=>line(s,{line_ordinal:0,snapshot_expected_line_count:s.expected_line_count||1}),
          quality_status==="RECONCILED"?"23505":"23503");
        await finish(j);
      }
      await seal();
    });
    await test("zero-line reconciliation still requires native controls; N=1 and upper ordinal boundary",async()=>{
      const j=await job();
      const zero=await snapshot(j,{expected_line_count:0});
      await reject(seal,"P0001",/net-income control/);
      await client.query("ROLLBACK; BEGIN");
      const single=await snapshot(await job(),{expected_line_count:1});
      await line(single,{line_ordinal:0,row_kind:"CONTROL",qbo_account_id:null,section_code:null,
        control_key:"PL_NET_INCOME",reported_amount:"0",calculated_amount:"0"});
      await seal(); await finish({id:single.job_id});
      const max=await snapshot(await job(),{expected_line_count:100100,quality_status:"UNRECONCILED"});
      await line(max,{line_ordinal:100099});
      await reject(()=>line(max,{line_ordinal:100100}),"23514");
      await reject(seal,"P0001",/incomplete/);
    });
    await test("savepoint rollback frees only unsealed slots and cannot mutate sealed evidence",async()=>{
      const s=await snapshot(await job(),{expected_line_count:1,quality_status:"UNRECONCILED"});
      await client.query("SAVEPOINT before_line");
      await line(s,{line_ordinal:0}); await seal();
      await client.query("ROLLBACK TO SAVEPOINT before_line");
      await reject(seal,"P0001",/incomplete/);
      await line(s,{line_ordinal:0,reported_amount:"999"}); await seal();
      await client.query("RELEASE SAVEPOINT before_line");
      await reject(()=>line(s,{line_ordinal:0}),"23505");
      await reject(()=>client.query(\`UPDATE \${table("financial_statement_lines")} SET reported_amount=1 WHERE snapshot_id=$1\`,[s.id]),"P0001");
    });
    await test("multi-row insert/select and ON CONFLICT cannot overfill or hide missing lines",async()=>{
      const j=await job(),s=await snapshot(j,{expected_line_count:2,quality_status:"UNRECONCILED"});
      const insert=\`INSERT INTO \${table("financial_statement_lines")}
        (snapshot_id,organization_id,company_id,integration_id,statement_type,line_ordinal,
         snapshot_expected_line_count,line_key,source_path,row_kind,qbo_account_id,source_name,section_code,reported_amount)
        SELECT $1,$2,$3,$4,$5,x,2,'batch-'||x,'/synthetic/'||x,'ACCOUNT','batch-'||x,'Synthetic','Income',0
        FROM generate_series(0,$6::integer) x\`;
      const p=[s.id,s.organization_id,s.company_id,s.integration_id,s.statement_type];
      await reject(()=>client.query(insert,[...p,2]),"23514");
      assert.equal(Number((await client.query(\`SELECT count(*) AS n FROM \${table("financial_statement_lines")} WHERE snapshot_id=$1\`,[s.id])).rows[0].n),0);
      await client.query(insert,[...p,1]); await seal();
      const skipped=await client.query(insert+" ON CONFLICT DO NOTHING",[...p,1]);
      assert.equal(skipped.rowCount,0);
      await reject(()=>client.query(insert+" ON CONFLICT DO NOTHING",[...p,2]),"23514");
      await finish(j);
      const incomplete=await snapshot(await job(),{expected_line_count:2,quality_status:"UNRECONCILED"});
      await client.query(insert+" ON CONFLICT DO NOTHING",[incomplete.id,incomplete.organization_id,incomplete.company_id,incomplete.integration_id,incomplete.statement_type,0]);
      await client.query(insert+" ON CONFLICT DO NOTHING",[incomplete.id,incomplete.organization_id,incomplete.company_id,incomplete.integration_id,incomplete.statement_type,0]);
      await reject(seal,"P0001",/incomplete/);
    });
    await test("full maximum-size line set seals without per-line aggregate triggers",async()=>{
      const s=await snapshot(await job(),{expected_line_count:100100,quality_status:"UNRECONCILED"});
      const started=Date.now();
      await client.query(\`INSERT INTO \${table("financial_statement_lines")}
        (snapshot_id,organization_id,company_id,integration_id,statement_type,line_ordinal,
         snapshot_expected_line_count,line_key,source_path,row_kind,qbo_account_id,source_name,section_code,reported_amount)
        SELECT $1,$2,$3,$4,$5,x,100100,'max-'||x,'/max/'||x,'ACCOUNT','max-'||x,'Synthetic','Income',0
        FROM generate_series(0,100099) x\`,[s.id,s.organization_id,s.company_id,s.integration_id,s.statement_type]);
      await seal();
      observations.push({name:"100100-line synthetic insert plus seal elapsed milliseconds",value:Date.now()-started});
    });
    await test("expired lease after waiting for job lock rejects stale publication",async()=>{
      const j=await job();
      await client.query(\`UPDATE \${table("financial_sync_jobs")} SET lease_expires_at=clock_timestamp()+interval '400 milliseconds' WHERE id=$1\`,[j.id]);
      await client.query("COMMIT; BEGIN");
      await peer.query("BEGIN");
      await peer.query(\`SELECT id FROM \${table("financial_sync_jobs")} WHERE id=$1 FOR UPDATE\`,[j.id]);
      const pending=reject(()=>snapshot(j),"P0001",/lease/);
      await peer.query("SELECT pg_sleep(0.6)");
      await peer.query("COMMIT");
      await pending;
    });
    await test("lease takeover rejects old attempt/generation and accepts current fence",async()=>{
      // Clear only synthetic running jobs committed by earlier concurrency cases.
      await client.query(\`UPDATE \${table("financial_sync_jobs")} SET status='CANCELLED',lease_id=NULL,lease_expires_at=NULL,finished_at=clock_timestamp() WHERE status='RUNNING'\`);
      const old=await job(); const fresh={...old,attempt_count:2,lease_id:randomUUID(),lease_generation:2};
      await client.query(\`UPDATE \${table("financial_sync_jobs")} SET attempt_count=2,lease_id=$1,lease_generation=2 WHERE id=$2\`,[fresh.lease_id,old.id]);
      await reject(()=>snapshot(old),"P0001",/lease/);
      const current=await snapshot(fresh); await pl(current); await seal();
    });
    await test("deferred commit failure rolls back snapshot, lines and job completion atomically",async()=>{
      await client.query(\`UPDATE \${table("financial_sync_jobs")} SET status='CANCELLED',lease_id=NULL,lease_expires_at=NULL,finished_at=clock_timestamp() WHERE status='RUNNING'\`);
      const j=await job(),s=await snapshot(j);
      await line(s); await finish(j);
      let error;
      try { await client.query("COMMIT"); } catch(e) { error=e; }
      assert.equal(error?.code,"P0001"); assert.match(error.message,/incomplete/);
      await client.query("BEGIN");
      for(const [t,key,id] of [["financial_sync_jobs","id",j.id],["financial_statement_snapshots","id",s.id],
        ["financial_statement_lines","snapshot_id",s.id]]) {
        assert.equal(Number((await client.query(\`SELECT count(*) AS n FROM \${table(t)} WHERE \${H.quote(key)}=$1\`,[id])).rows[0].n),0);
      }
    });
    await test("six-column FK, immediate ordinal keys, domains, generated difference and trigger catalog",async()=>{
      const keys=(await client.query(\`SELECT c.conname,c.condeferrable,
        ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(attnum,ord)
          JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum ORDER BY k.ord) AS src,
        ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY k(attnum,ord)
          JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.attnum ORDER BY k.ord) AS dst
        FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace
        WHERE n.nspname=$1 AND c.conname IN ('fin_line_parent_fk','fin_line_ordinal_uq')\`,[schema])).rows;
      const fk=keys.find(k=>k.conname==="fin_line_parent_fk");
      assert.deepEqual(fk.src,["snapshot_id","organization_id","company_id","integration_id","statement_type","snapshot_expected_line_count"]);
      assert.deepEqual(fk.dst,["id","organization_id","company_id","integration_id","statement_type","expected_line_count"]);
      assert(keys.every(k=>!k.condeferrable));
      const columns=(await client.query(\`SELECT c.relname,a.attname,t.typname,t.typtype,
        a.attnotnull,a.attgenerated,pg_get_expr(d.adbin,d.adrelid) AS expression
        FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid
        JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_type t ON t.oid=a.atttypid
        LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
        WHERE n.nspname=$1 AND c.relname IN ('financial_statement_lines','financial_statement_snapshots')
          AND a.attnum>0 AND NOT a.attisdropped\`,[schema])).rows;
      const col=(relation,name)=>columns.find(c=>c.relname===relation&&c.attname===name);
      assert.equal(col("financial_statement_lines","reported_amount").typname,"financial_source_amount");
      assert.equal(col("financial_statement_lines","reported_amount").typtype,"d");
      assert.equal(col("financial_statement_lines","calculated_amount").typname,"financial_calculated_amount");
      assert.equal(col("financial_statement_lines","difference").attgenerated,"s");
      assert.match(col("financial_statement_lines","difference").expression,/calculated_amount.*reported_amount/);
      assert.equal(col("financial_statement_snapshots","ingest_xid").typname,"xid8");
      for(const name of ["line_ordinal","snapshot_expected_line_count"]) {
        assert.equal(col("financial_statement_lines",name).attnotnull,true);
      }
      const triggers=(await client.query(\`SELECT tgname FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
        JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND NOT t.tgisinternal\`,[schema])).rows;
      assert.equal(triggers.length,6);
      observations.push({name:"future Drizzle FK contract",value:keys});
      observations.push({name:"future Drizzle domain/generated/xid8 contract",value:columns.filter(c=>
        ["reported_amount","calculated_amount","difference","ingest_xid","line_ordinal","snapshot_expected_line_count"].includes(c.attname))});
    });
    // These are explicit residual-risk probes, not claims that the schema
    // implements stricter policies than its current SQL.
    await test("residual probe: lease may expire after open while publication keeps job lock",async()=>{
      await client.query(\`UPDATE \${table("financial_sync_jobs")} SET status='CANCELLED',lease_id=NULL,lease_expires_at=NULL,finished_at=clock_timestamp() WHERE status='RUNNING'\`);
      const j=await job(),s=await snapshot(j); await pl(s);
      await client.query(\`UPDATE \${table("financial_sync_jobs")} SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1\`,[j.id]);
      await seal(); await finish(j); await client.query("COMMIT; BEGIN");
      observations.push({risk:"lease expiry is checked at snapshot opening, not at final commit",confirmed:true});
    });
    await test("residual probe: identity guard permits lease replacement without generation increment",async()=>{
      const j=await job();
      await client.query(\`UPDATE \${table("financial_sync_jobs")} SET lease_id=$1 WHERE id=$2\`,[randomUUID(),j.id]);
      observations.push({risk:"claim/reclaim must enforce fresh generation; SQL rejects decreases only",confirmed:true});
    });
`;
module.exports={instrument};
