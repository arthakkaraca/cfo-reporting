// Fail closed: the active schema intentionally does not own canonical SQL
// domains/triggers yet. Never let ordinary push erase or weaken them.
const {Client}=require("pg");
const canonicalObjects=[
  "financial_sync_schedules","financial_sync_jobs",
  "financial_statement_snapshots","financial_statement_lines",
  "financial_source_amount","financial_calculated_amount"
];
async function assertSafeSchemaPush(db){
  const {rows}=await db.query(`SELECT name FROM unnest($1::text[]) AS name
    WHERE to_regclass('public.'||name) IS NOT NULL OR to_regtype('public.'||name) IS NOT NULL`,
    [canonicalObjects]);
  if(rows.length)throw new Error(
    "Schema push blocked: canonical financial objects exist, but the active Drizzle schema does not safely manage their domains/triggers. Obtain separate migration approval and complete the reviewed schema integration first."
  );
}
async function main(){
  const db=new Client({connectionString:process.env.DATABASE_URL});
  try{await db.connect();await assertSafeSchemaPush(db);console.log("PASS: canonical financial schema is absent; existing schema push may proceed.");}
  finally{await db.end();}
}
module.exports={assertSafeSchemaPush,canonicalObjects};
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=1;});
