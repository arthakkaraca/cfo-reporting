// REVIEW-ONLY Drizzle declarations. Deliberately NOT exported by src/schema.
// The approved SQL is the single source for defaults/checks/FKs/indexes here.
// This small, strict adapter accepts only the proposal's grammar, fails on
// unknown constructs, and is checked against a real isolated PostgreSQL clone.
// It does NOT represent domains/functions/triggers (unsupported by Drizzle Kit).
const assert=require("node:assert/strict");
const {sql,getTableName,isTable}=require("drizzle-orm");
const {pgTable,pgSchema,customType,check,foreignKey,unique,index,uniqueIndex}=require("drizzle-orm/pg-core");
const {splitSql}=require("../phase2a-rehearsal.test.cjs");

function parts(text){
  const out=[];let depth=0,start=0,quoted=false;
  for(let i=0;i<text.length;i++){
    if(text[i]==="'"){
      if(quoted && text[i+1]==="'"){i++;continue;}
      quoted=!quoted;
    }else if(!quoted){
      if(text[i]==="(")depth++;
      if(text[i]===")")depth--;
      if(text[i]===","&&depth===0){out.push(text.slice(start,i).trim());start=i+1;}
    }
  }
  assert.equal(depth,0);assert.equal(quoted,false);
  out.push(text.slice(start).trim());return out;
}
const names=s=>parts(s).map(s=>{assert.match(s,/^[a-z_][a-z_0-9]*$/);return s;});
function declareFinancialTables(proposal,legacy,namespace="public"){
  assert.match(namespace,/^[a-z_][a-z_0-9]*$/);
  const statements=splitSql(proposal).map(s=>s.replace(/--[^\n]*/g,"").trim());
  const byName=Object.fromEntries(Object.values(legacy).filter(isTable).map(t=>[getTableName(t),t]));
  const declarations={};
  const tableStatements=statements.filter(s=>s.startsWith("CREATE TABLE "));
  assert.equal(tableStatements.length,4);
  for(const statement of tableStatements){
    const match=statement.match(/^CREATE TABLE public\.([a-z_]+)\s*\(([\s\S]*)\);$/);assert.ok(match);
    const [,name,body]=match,columns={},extras=[];
    for(const definition of parts(body)){
      if(definition.startsWith("CONSTRAINT ")){extras.push(definition);continue;}
      const m=definition.match(/^([a-z_][a-z_0-9]*)\s+((?:public\.)?[a-z_0-9]+)\s*([\s\S]*)$/);assert.ok(m,definition);
      const [,column,type,tail]=m;
      let builder;
      if(type==="public.integration_provider")builder=legacy.integrationProvider(column);
      else if(type==="public.statement_report_type")builder=legacy.statementReportType(column);
      else{
        const dt=type.replace(/^public\./,`${namespace}.`);
        builder=customType({dataType:()=>dt})(column);
      }
      if(/\bPRIMARY KEY\b/.test(tail))builder=builder.primaryKey();
      if(/\bNOT NULL\b/.test(tail))builder=builder.notNull();
      const defaultMatch=tail.match(/\bDEFAULT\s+([\s\S]*?)(?=\s+CHECK|\s+REFERENCES|$)/);
      if(defaultMatch)builder=builder.default(sql.raw(defaultMatch[1].trim()));
      const generated=tail.match(/GENERATED ALWAYS AS \(([\s\S]*)\) STORED/);
      if(generated)builder=builder.generatedAlwaysAs(sql.raw(generated[1]));
      const inlineCheck=tail.match(/\bCHECK\s*(\([\s\S]*\))$/);
      if(inlineCheck)extras.push(`CONSTRAINT ${name}_${column}_check CHECK ${inlineCheck[1]}`);
      const inlineReference=tail.match(/\bREFERENCES ([\s\S]*)$/);
      if(inlineReference)extras.push(`CONSTRAINT ${name}_${column}_fkey FOREIGN KEY (${column}) REFERENCES ${inlineReference[1]}`);
      columns[column]=builder;
    }
    const tableFactory=namespace==="public"?pgTable:pgSchema(namespace).table;
    const table=tableFactory(name,columns,t=>{
      const constraints=extras.map(definition=>{
        const m=definition.match(/^CONSTRAINT ([a-z_][a-z_0-9]*) ([\s\S]*)$/);assert.ok(m,definition);
        const [,constraint,body]=m;
        if(/^CHECK\s/.test(body))return check(constraint,sql.raw(body.replace(/^CHECK\s+/,"")));
        const uq=body.match(/^UNIQUE\s*\(([\s\S]*)\)$/);
        if(uq)return unique(constraint).on(...names(uq[1]).map(n=>t[n]));
        const fk=body.match(/^FOREIGN KEY\s*\(([\s\S]*?)\)\s+REFERENCES public\.([a-z_]+)\s*\(([\s\S]*?)\)\s*([\s\S]*)$/);
        assert.ok(fk,definition);
        const target=byName[fk[2]];assert.ok(target,fk[2]);
        // Legacy property names are camelCase; match physical column names.
        const targetColumns=Object.fromEntries(Object.values(target).filter(v=>v?.name).map(v=>[v.name,v]));
        let key=foreignKey({name:constraint,columns:names(fk[1]).map(n=>t[n]),foreignColumns:names(fk[3]).map(n=>targetColumns[n])});
        if(/ON UPDATE RESTRICT/.test(fk[4]))key=key.onUpdate("restrict");
        if(/ON DELETE RESTRICT/.test(fk[4]))key=key.onDelete("restrict");
        return key;
      });
      for(const statement of statements){
        const m=statement.match(/^CREATE (UNIQUE )?INDEX ([a-z_]+)\s+ON public\.([a-z_]+)\s*\(([\s\S]*?)\)\s*(?:WHERE ([\s\S]*?))?;$/);
        if(!m||m[3]!==name)continue;
        let idx=(m[1]?uniqueIndex:index)(m[2]).on(...parts(m[4]).map(s=>{
          const [column,sort]=s.split(/\s+/);assert.ok(t[column],column);
          return sort==="DESC"?t[column].desc():t[column];
        }));
        if(m[5])idx=idx.where(sql.raw(m[5]));
        constraints.push(idx);
      }
      return constraints;
    });
    byName[name]=table;declarations[name]=table;
  }
  return declarations;
}
module.exports={declareFinancialTables,parts};
