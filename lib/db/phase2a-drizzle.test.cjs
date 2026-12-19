// Diff inspection only: no generated migrations run.
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const crypto=require("node:crypto");
const {generateDrizzleJson,generateMigration}=require("drizzle-kit/api");
const {execFileSync}=require("node:child_process");
const {isTable,getTableName}=require("drizzle-orm");
const esbuild=require("../../artifacts/api-server/node_modules/esbuild");
const {declareFinancialTables}=require("./proposals/financial-statements.cjs");
const {assertSafeSchemaPush}=require("./schema-push-guard.cjs");
const {quote,approvedDDL,client,cloneEmpty,fingerprint}=require("./phase2a-test-support.cjs");
async function loadDeclarations(){
  const build=await esbuild.build({
    entryPoints:[path.join(__dirname,"src/schema/index.ts")],
    bundle:true,platform:"node",format:"cjs",packages:"external",write:false
  });
  const mod={exports:{}};
  new Function("require","module","exports",build.outputFiles[0].text)(require,mod,mod.exports);
  return mod.exports;
}
async function main(){
  const ddl=approvedDDL();
  const proposal=fs.readFileSync("docs/sql/phase-2a-financial-statements.proposed.sql","utf8");
  const current=await loadDeclarations();
  const candidate=declareFinancialTables(proposal,current);
  const before=generateDrizzleJson(current),after=generateDrizzleJson({...current,...candidate});
  for(const [name,table]of Object.entries(before.tables))assert.deepEqual(after.tables[name],table);
  const additive=await generateMigration(before,after);
  assert.ok(additive.some(s=>s.startsWith('CREATE TABLE "financial_statement_snapshots"')));
  for(const statement of additive){
    assert.doesNotMatch(statement,/\bDROP\b|\bTRUNCATE\b/);
    const name=statement.match(/^(?:CREATE TABLE|ALTER TABLE) "([^"]+)"/);
    if(name)assert.ok(Object.hasOwn(candidate,name[1]),"No legacy table changes");
  }
  console.log(`PASS: review-only Drizzle declarations generate ${additive.length} additive statements; legacy declarations unchanged`);
  const db=await client(),schema="financial_diff_"+crypto.randomBytes(6).toString("hex");
  const baseline=await fingerprint(db);
  let created=false;
  try{
    await assertSafeSchemaPush(db); // Actual application remains pre-canonical.
    await db.query("BEGIN");
    await cloneEmpty(db,schema,ddl);
    await db.query("COMMIT");created=true;
    const safeTarget={
      query:(text,params)=>db.query(text.replaceAll("'public.'",`'${schema}.'`),params)
    };
    await assert.rejects(assertSafeSchemaPush(safeTarget),/Schema push blocked/);
    console.log("PASS: ordinary and forced push entrypoints fail closed when canonical objects exist");
    const cloneCandidate=declareFinancialTables(proposal,current,schema);
    // Test-only relocation of legacy table metadata; never writes a public table.
    for(const t of Object.values(current).filter(isTable))t[Symbol.for("drizzle:Schema")]=schema;
    const imports={...current,...cloneCandidate};
    const snapshot=generateDrizzleJson(imports);
    const catalog=(await db.query(`SELECT table_name,column_name,is_nullable,udt_name,domain_name
      FROM information_schema.columns WHERE table_schema=$1 ORDER BY table_name,ordinal_position`,[schema])).rows;
    for(const [name]of Object.entries(cloneCandidate)){
      const declared=snapshot.tables[`${schema}.${name}`];assert.ok(declared,name);
      const physical=catalog.filter(c=>c.table_name===name);
      assert.equal(Object.keys(declared.columns).length,physical.length,name);
      for(const c of physical){
        assert.ok(declared.columns[c.column_name],`${name}.${c.column_name}`);
        assert.equal(declared.columns[c.column_name].notNull,c.is_nullable==="NO",`${name}.${c.column_name} nullability`);
        if(c.domain_name)assert.ok(declared.columns[c.column_name].type.endsWith(c.domain_name));
        else assert.equal(declared.columns[c.column_name].type.replace(/^public\./,""),
          {int2:"smallint",int4:"integer",int8:"bigint",bool:"boolean"}[c.udt_name]??c.udt_name,
          `${name}.${c.column_name} SQL type`);
      }
      const constraints=(await db.query(`SELECT c.conname,c.contype,c.convalidated,
        c.confupdtype,c.confdeltype,r.relname AS target,n.nspname AS target_schema,
        ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY AS k(num,ord)
          JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.num ORDER BY k.ord) AS columns,
        ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY AS k(num,ord)
          JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.num ORDER BY k.ord) AS target_columns
        FROM pg_constraint c LEFT JOIN pg_class r ON r.oid=c.confrelid
        LEFT JOIN pg_namespace n ON n.oid=r.relnamespace
        WHERE c.conrelid=$1::regclass ORDER BY c.conname`,[`${schema}.${name}`])).rows;
      assert.deepEqual(Object.keys(declared.checkConstraints).sort(),
        constraints.filter(c=>c.contype==="c").map(c=>c.conname).sort(),`${name} CHECK declarations`);
      assert.deepEqual(Object.keys(declared.uniqueConstraints).sort(),
        constraints.filter(c=>c.contype==="u").map(c=>c.conname).sort(),`${name} UNIQUE declarations`);
      assert.deepEqual(Object.keys(declared.foreignKeys).sort(),
        constraints.filter(c=>c.contype==="f").map(c=>c.conname).sort(),`${name} FK declarations`);
      for(const c of constraints){
        assert.equal(c.convalidated,true);
        if(c.contype==="f"){
          const fk=declared.foreignKeys[c.conname];
          assert.deepEqual(fk.columnsFrom,c.columns);assert.deepEqual(fk.columnsTo,c.target_columns);
          assert.equal(fk.tableTo,c.target);assert.equal(c.target_schema,schema,"No public FK targets");
          assert.equal(fk.onDelete,{r:"restrict",a:"no action"}[c.confdeltype]);
          assert.equal(fk.onUpdate,{r:"restrict",a:"no action"}[c.confupdtype]);
        }
        if(c.contype==="u")assert.deepEqual(declared.uniqueConstraints[c.conname].columns,c.columns);
      }
      const indexes=(await db.query(`SELECT i.relname AS name,x.indisunique,x.indpred IS NOT NULL AS partial,
        ARRAY(SELECT a.attname::text FROM unnest(x.indkey) WITH ORDINALITY AS k(num,ord)
          JOIN pg_attribute a ON a.attrelid=x.indrelid AND a.attnum=k.num ORDER BY k.ord) AS columns
        FROM pg_index x JOIN pg_class i ON i.oid=x.indexrelid
        WHERE x.indrelid=$1::regclass AND NOT EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conindid=x.indexrelid)
        ORDER BY i.relname`,[`${schema}.${name}`])).rows;
      assert.deepEqual(Object.keys(declared.indexes).sort(),indexes.map(i=>i.name).sort(),`${name} indexes`);
      for(const i of indexes){
        const idx=declared.indexes[i.name];
        assert.deepEqual(idx.columns.map(c=>c.expression),i.columns);
        assert.equal(idx.isUnique,i.indisunique);assert.equal(Boolean(idx.where),i.partial);
      }
    }
    console.log("PASS: canonical columns/types/nullability, exact domains, CHECK/UNIQUE/FK names, ordered FK targets/actions and index definitions match PostgreSQL");
    // The installed programmatic push adapter drops bound introspection
    // parameters. Use CLI pull (read only), then generate an unapplied diff.
    execFileSync(process.execPath,[path.join(__dirname,"node_modules/drizzle-kit/bin.cjs"),
      "pull","--config",path.join(__dirname,"proposals/drizzle-review.config.cjs")],{
      cwd:path.resolve(__dirname,"../.."),
      env:{...process.env,CFO_PHASE2A_REVIEW_SCHEMA:schema},timeout:60000,stdio:"pipe"
    });
    const outputDir=path.resolve(__dirname,"../../.local/phase2a-introspection",schema);
    const metaDir=path.join(outputDir,"meta");
    const snapshotFile=fs.readdirSync(metaDir).find(n=>n.endsWith("_snapshot.json"));
    assert.ok(snapshotFile,"CLI must produce an introspected snapshot");
    const actual=JSON.parse(fs.readFileSync(path.join(metaDir,snapshotFile),"utf8"));
    const diff=await generateMigration(actual,snapshot);
    const relevant=diff.filter(s=>
      /financial_(?:sync|statement|source_amount|calculated_amount)/.test(s));
    const typeChanges=relevant.filter(s=>/ALTER COLUMN.*SET DATA TYPE/.test(s));
    console.log(`Read-only Kit diff: ${relevant.length} canonical statements; ${relevant.filter(s=>s.includes("DROP CONSTRAINT")).length} constraint replacements; ${typeChanges.length} type changes.`);
    for(const s of typeChanges.filter(s=>/reported_amount|calculated_amount/.test(s)))console.log("Domain diff:",s.replaceAll(schema,"<test_schema>"));
    assert.ok(relevant.some(s=>s.includes("DROP CONSTRAINT")),"Record serializer churn rather than assuming a safe empty diff");
    assert.ok(!typeChanges.some(s=>/reported_amount|calculated_amount/.test(s)),
      "Kit must not replace either exact numeric domain column");
    assert.ok(!relevant.some(s=>/\bDROP (?:TABLE|TYPE|DOMAIN)\b/.test(s)),
      "Matching declarations must not remove canonical tables or domain types");
    // A harmless serializer difference is not permission to execute a diff.
    // This tool cannot model the domain CREATE/CHECK or the PL/pgSQL triggers,
    // even if its table/column diff happens to be empty.
    assert.equal(Object.hasOwn(snapshot,"domains"),false);
    assert.equal(Object.hasOwn(snapshot,"triggers"),false);
    const removals=await generateMigration(after,before);
    for(const name of Object.keys(candidate))assert.ok(removals.some(s=>s.includes(`DROP TABLE "${name}"`)),name);
    console.log("PASS: regression demonstrates old declarations propose all four canonical table drops; guarded push prevents that path");
    // Domains alone must also stop push, even if no canonical tables remain.
    for(const name of Object.keys(candidate).reverse())await db.query(`DROP TABLE ${quote(schema)}.${quote(name)} CASCADE`);
    await assert.rejects(assertSafeSchemaPush(safeTarget),/Schema push blocked/);
    assert.deepEqual(await fingerprint(db),baseline);
    console.log("PASS: residual domains also block push; no generated DDL applied; application rows/keys/indexes unchanged");
  }finally{
    await db.query("ROLLBACK").catch(()=>{});
    if(created)await db.query(`DROP SCHEMA ${quote(schema)} CASCADE`);
    assert.equal((await db.query("SELECT to_regnamespace($1) AS n",[schema])).rows[0].n,null);
    fs.rmSync(path.resolve(__dirname,"../../.local/phase2a-introspection",schema),{recursive:true,force:true});
    await db.end();
  }
}
module.exports={loadDeclarations};
if(require.main===module)main().catch(e=>{console.error("FAIL:",e.message);process.exitCode=1;});
