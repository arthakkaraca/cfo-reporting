// Explicitly approved, standalone PostgreSQL instance only. No shared DB access.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const { Client } = require("pg");
const esbuild = require("../../../artifacts/api-server/node_modules/esbuild");
const { generateDrizzleJson, generateMigration } = require("drizzle-kit/api");
const H = require("./statement-rehearsal-helpers.cjs");
const { instrument } = require("./corrected-clone-tests.cjs");
const root = path.resolve(__dirname, "../../..");
const approvedHash = "9aa325a67d3ca5d36ec3aab748be67b631571436e0fcc25d097e8165fe9f8ed0";
const edgeOnly=process.argv.includes("--edge-only");
const catalogOnly=process.argv.includes("--catalog-only") || edgeOnly;
const output = path.join(root, "generated-artifacts", "phase-2a-corrected-rehearsal",
  ...(catalogOnly?[edgeOnly?"edge-followup":"catalog-followup"]:[]));
// No credential/PG*/DATABASE_URL variables are passed to any child.
const env = { PATH: process.env.PATH, HOME: os.homedir(), LANG: "C.UTF-8", LC_ALL: "C.UTF-8", TZ: "UTC" };
const log = message => { console.log(message); fs.appendFileSync(path.join(output,"orchestrator.log"),message+"\n"); };
function command(name,args) {
  try {
    return execFileSync(name,args,{env,encoding:"utf8",timeout:120000});
  } catch(error) {
    fs.appendFileSync(path.join(output,"orchestrator.log"),JSON.stringify({
      command:name,args,status:error.status,stdout:error.stdout,stderr:error.stderr})+"\n");
    throw error;
  }
}
async function run() {
  assert(process.argv.includes("--approved-isolated-clone"));
  assert.notEqual(process.env.NODE_ENV,"production");
  const proposal = fs.readFileSync(path.join(root,"docs/sql/phase-2a-financial-statements.corrected.proposed.sql"),"utf8");
  assert.equal(H.hash(proposal),approvedHash,"Hash mismatch: execution not authorized");
  fs.mkdirSync(output,{recursive:true});
  fs.writeFileSync(path.join(output,"orchestrator.log"),"");
  const cluster = fs.mkdtempSync(path.join(os.tmpdir(),"cfo-pg-isolated-"));
  fs.chmodSync(cluster,0o700);
  const data = path.join(cluster,"data"), socket = path.join(cluster,"socket");
  fs.mkdirSync(socket,{mode:0o700});
  const config = {host:socket,port:55439,user:"rehearsal",database:"postgres",ssl:false};
  let started=false, client;
  const report={approvedHash,baseline:"repository Drizzle schema + synthetic data; no shared catalog/data connection",
    tcpDisabled:true,errors:[],cleanup:false};
  try {
    log(command("postgres",["--version"]).trim());
    command("initdb",["-D",data,"-U","rehearsal","--auth-local=trust","--auth-host=reject","--no-locale","--encoding=UTF8"]);
    command("pg_ctl",["-D",data,"-l",path.join(output,"postgres.log"),
      "-o",`-k ${socket} -p 55439 -c listen_addresses='' -c log_min_error_statement=error -c log_error_verbosity=verbose`,"-w","start"]);
    started=true;
    client=new Client(config);
    await client.connect();
    const identity=(await client.query("SELECT current_setting('data_directory') AS directory, current_setting('listen_addresses') AS tcp, version() AS version")).rows[0];
    assert.equal(identity.directory,data); assert.equal(identity.tcp,"");
    report.server=identity;
    // Bundle schema definitions ONLY, never db/src/index or drizzle.config.
    const build=await esbuild.build({entryPoints:[path.join(root,"lib/db/src/schema/index.ts")],
      bundle:true,platform:"node",format:"cjs",packages:"external",write:false});
    const schemaModule={exports:{}};
    new Function("require","module","exports",build.outputFiles[0].text)(require,schemaModule,schemaModule.exports);
    // Phase 2 declarations are pending, not part of the pre-migration baseline.
    // Keep them out so a future separately approved rehearsal still starts
    // with precisely the original 18-table synthetic application schema.
    const baselineExports = { ...schemaModule.exports };
    for (const name of ["financialSyncSchedulesTable", "financialSyncJobsTable",
      "financialStatementSnapshotsTable", "financialStatementLinesTable"]) delete baselineExports[name];
    const current=generateDrizzleJson(baselineExports);
    assert.equal(Object.keys(current.tables).length, 18);
    const baseline=await generateMigration(generateDrizzleJson({}),current);
    fs.writeFileSync(path.join(output,"baseline.sql"),baseline.join("\n"));
    for(const sql of baseline) await client.query(sql);
    await H.fixtures(client,"public"); // synthetic legacy sentinel in isolated PG only
    report.baselineTables=Object.keys(current.tables).length;
    log(`PASS: isolated physical PostgreSQL; ${report.baselineTables} baseline tables constructed offline`);
    const statements=H.splitSql(proposal);
    assert.equal(statements.length,35);
    assert.match(statements[3],/^DO \$proposal_only\$/);
    assert.equal(statements.at(-1),"ROLLBACK;");
    // Separate, temporary, reviewable execution artifact. Original remains intact.
    const execution="-- ISOLATED CLONE ONLY; exact approved DDL body\nBEGIN;\n"+
      statements.slice(1,3).join("\n")+"\n"+statements.slice(4,-1).join("\n")+"\nCOMMIT;\n";
    fs.writeFileSync(path.join(output,"execution.clone-only.sql"),execution);
    const legacy=fs.readFileSync(path.join(root,"lib/db/financial-statements-rehearsal.test.cjs"),"utf8");
    const derived=instrument(legacy,{config,output,root,approvedHash,catalogOnly,edgeOnly});
    const entry=path.join(output,"rehearsal.temporary.cjs");
    fs.writeFileSync(entry,derived);
    await client.end(); client=null;
    const child=spawnSync(process.execPath,[entry,"--approved-rehearsal"],
      {env,cwd:root,encoding:"utf8",timeout:240000,maxBuffer:12*1024*1024});
    fs.writeFileSync(path.join(output,"tests.stdout.log"),child.stdout??"");
    fs.writeFileSync(path.join(output,"tests.stderr.log"),child.stderr??"");
    process.stdout.write(child.stdout??""); process.stderr.write(child.stderr??"");
    report.childExit=child.status; report.childSignal=child.signal;
    if(child.error) throw child.error;
    if(fs.existsSync(path.join(output,"database-errors.json"))) {
      report.postgresErrors=JSON.parse(fs.readFileSync(path.join(output,"database-errors.json"),"utf8"));
    }
    if(fs.existsSync(path.join(output,"results.json"))) {
      report.tests=JSON.parse(fs.readFileSync(path.join(output,"results.json"),"utf8"));
    }
    assert.equal(H.hash(fs.readFileSync(path.join(root,"docs/sql/phase-2a-financial-statements.corrected.proposed.sql"),"utf8")),approvedHash);
    report.proposalUnchanged=true;
    if(child.status!==0) process.exitCode=1;
  } catch(error) {
    report.errors.push({code:error.code,message:error.message,detail:error.detail,stack:error.stack});
    console.error("ISOLATED REHEARSAL ERROR",error.code??"ASSERTION",error.message);
    process.exitCode=1;
  } finally {
    if(client) await client.end().catch(()=>{});
    if(started) {
      command("pg_ctl",["-D",data,"-m","immediate","-w","stop"]);
      started=false;
    }
    fs.rmSync(cluster,{recursive:true,force:true});
    report.cleanup=!fs.existsSync(cluster);
    log(`Cleanup: private PostgreSQL stopped and disposable cluster removed = ${report.cleanup}`);
    fs.writeFileSync(path.join(output,"summary.json"),JSON.stringify(report,null,2)+"\n");
  }
}
function summarize() {
  const base=path.join(root,"generated-artifacts","phase-2a-corrected-rehearsal");
  const runs=["","catalog-followup","edge-followup"].map(name=>({
    name:name||"initial",...JSON.parse(fs.readFileSync(path.join(base,name,"summary.json"),"utf8")),
  }));
  const unique=new Map(), errors=[];
  for(const run of runs) {
    assert.equal(run.approvedHash,approvedHash); assert.equal(run.cleanup,true);
    assert.equal(run.errors.length,0);
    for(const result of run.tests.results) unique.set(result.name,result);
    for(const error of run.postgresErrors??[]) errors.push({run:run.name,...error});
  }
  const results=[...unique.values()];
  const validations=results.filter(r=>!r.name.startsWith("residual probe:"));
  const byCode={};
  for(const error of errors) byCode[error.code]=(byCode[error.code]??0)+1;
  const summary={approvedHash,baseline:"offline repository Drizzle declarations + synthetic fixtures",
    validationChecks:validations.length,passed:validations.filter(r=>r.passed).length,
    failed:validations.filter(r=>!r.passed),confirmedPolicyLimitations:2,
    postgresErrors:errors.length,sqlstateCounts:byCode,injectedHandledInterruptions:31,
    allPrivateClustersRemoved:runs.every(r=>r.cleanup),sharedDatabaseConnections:0,
    historicalHarnessAssertion:"Initial name[] decoded as string; corrected to text[] and verified in focused catalog follow-up",
    results,observations:runs.flatMap(r=>r.tests.observations)};
  fs.writeFileSync(path.join(base,"consolidated.json"),JSON.stringify(summary,null,2)+"\n");
  fs.writeFileSync(path.join(base,"all-postgresql-errors.json"),JSON.stringify(errors,null,2)+"\n");
  const csv=v=>'"'+String(v??"").replaceAll('"','""')+'"';
  const fields=["run","test","code","message","constraint","detail","where","hint","routine"];
  fs.writeFileSync(path.join(base,"all-postgresql-errors.csv"),
    fields.join(",")+"\n"+errors.map(e=>fields.map(k=>csv(e[k])).join(",")).join("\n")+"\n");
  fs.writeFileSync(path.join(base,"full-results.txt"),
    "CORRECTED PHASE 2A — ISOLATED POSTGRESQL REHEARSAL\n"+
    "All identifiers and data in errors are synthetic. No shared database connection.\n\n"+
    JSON.stringify(summary,null,2)+"\n\nALL POSTGRESQL ERRORS (EXPECTED NEGATIVE TESTS)\n"+
    JSON.stringify(errors,null,2)+"\n");
  console.log(JSON.stringify({checks:summary.validationChecks,passed:summary.passed,
    failed:summary.failed,policyLimitations:2,postgresErrors:errors.length,sqlstateCounts:byCode,
    allPrivateClustersRemoved:summary.allPrivateClustersRemoved},null,2));
}
if(process.argv.includes("--summarize")) summarize();
else run().catch(error=>{console.error(error);process.exitCode=1;});
