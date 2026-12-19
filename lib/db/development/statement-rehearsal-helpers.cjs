// Development-only rehearsal support. No application imports or provider calls.
const assert = require("node:assert/strict");
const { createHash, randomUUID } = require("node:crypto");
const quote = name => {
  assert.match(name, /^[a-z_][a-z0-9_]*$/);
  return `"${name}"`;
};
const literal = value => "'" + value.replaceAll("'", "''") + "'";
const hash = value => createHash("sha256").update(value).digest("hex");

function splitSql(source) {
  const statements = [];
  let buffer = "", i = 0;
  while (i < source.length) {
    if (source.startsWith("--", i)) {
      const end = source.indexOf("\n", i);
      i = end < 0 ? source.length : end + 1; buffer += " "; continue;
    }
    const tag = source.slice(i).match(/^\$[a-z_][a-z_0-9]*\$|^\$\$/i)?.[0];
    if (tag) {
      const end = source.indexOf(tag, i + tag.length);
      assert.ok(end >= 0, "Unclosed dollar quote");
      buffer += source.slice(i, end + tag.length); i = end + tag.length; continue;
    }
    if (source[i] === "'" || source[i] === '"') {
      const start = i, q = source[i++];
      let closed = false;
      while (i < source.length) {
        if (source[i++] === q) {
          if (source[i] === q) { i++; continue; }
          closed = true; break;
        }
      }
      assert.ok(closed, "Unclosed SQL quote");
      buffer += source.slice(start, i); continue;
    }
    const c = source[i++]; buffer += c;
    if (c === ";") { statements.push(buffer.trim()); buffer = ""; }
  }
  assert.equal(buffer.trim(), "");
  return statements;
}

async function catalog(client) {
  // Qualification is intentional: reconstructed DDL must not retain public refs.
  await client.query("SET LOCAL search_path = pg_catalog");
  const { rows: tables } = await client.query(`
    SELECT c.oid, c.relname AS name,
      (SELECT jsonb_agg(jsonb_build_object(
        'name',a.attname,'type',format_type(a.atttypid,a.atttypmod),
        'notNull',a.attnotnull,'identity',a.attidentity,'generated',a.attgenerated,
        'default',pg_get_expr(d.adbin,d.adrelid)) ORDER BY a.attnum)
       FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
       WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped) AS columns,
      (SELECT jsonb_agg(jsonb_build_object('name',p.conname,'type',p.contype,
        'definition',pg_get_constraintdef(p.oid),'validated',p.convalidated,
        'columns',(SELECT jsonb_agg(a.attname ORDER BY k.ordinality)
          FROM unnest(p.conkey) WITH ORDINALITY k(attnum,ordinality)
          JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum=k.attnum))
        ORDER BY p.conname) FROM pg_constraint p WHERE p.conrelid=c.oid) AS constraints,
      (SELECT jsonb_agg(pg_get_indexdef(i.indexrelid) ORDER BY i.indexrelid)
       FROM pg_index i WHERE i.indrelid=c.oid
       AND NOT EXISTS(SELECT 1 FROM pg_constraint p WHERE p.conindid=i.indexrelid)) AS indexes
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind='r' ORDER BY c.relname`);
  const { rows: enums } = await client.query(`
    SELECT t.typname AS name,jsonb_agg(e.enumlabel ORDER BY e.enumsortorder) AS labels
    FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
    JOIN pg_enum e ON e.enumtypid=t.oid WHERE n.nspname='public'
    GROUP BY t.typname ORDER BY t.typname`);
  const { rows: [unsupported] } = await client.query(`
    SELECT (SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
      JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND NOT t.tgisinternal) AS triggers,
      (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public' AND (c.relkind IN ('p','S') OR c.relrowsecurity)) AS special`);
  assert.equal(Number(unsupported.triggers), 0, "Source triggers need explicit clone support");
  assert.equal(Number(unsupported.special), 0, "Partitions/sequences/RLS need explicit clone support");
  for (const t of tables) {
    assert.ok(t.constraints.some(c => c.type === "p"), "Every baseline table needs its actual PK");
    for (const col of t.columns) {
      assert.equal(col.identity, "", "Identity defaults require isolated sequence handling");
      assert.ok(!col.default?.includes("nextval("));
    }
    assert.ok(t.constraints.every(c => c.validated));
  }
  return { tables, enums };
}

function stateSql(tables, schema) {
  const ns = quote(schema), names = tables.map(t => literal(t.name)).join(",");
  const data = tables.map(t => {
    const pk = t.constraints.find(c => c.type === "p").columns.map(c => "r." + quote(c)).join(",");
    return `${literal(t.name)},(SELECT jsonb_build_object('rows',count(*),
      'hash',md5(coalesce(string_agg(row_to_json(r)::text,'|' ORDER BY ${pk}),'')))
      FROM ${ns}.${quote(t.name)} r)`;
  }).join(",");
  return `SELECT jsonb_build_object('data',jsonb_build_object(${data}),
    'constraints',(SELECT jsonb_agg(jsonb_build_array(p.oid::text,p.conname,
      pg_get_constraintdef(p.oid),p.convalidated) ORDER BY c.relname,p.conname)
      FROM pg_constraint p JOIN pg_class c ON c.oid=p.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname=${literal(schema)} AND c.relname IN (${names})),
    'indexes',(SELECT jsonb_agg(jsonb_build_array(i.indexrelid::text,pg_get_indexdef(i.indexrelid),
      i.indisvalid,i.indisready) ORDER BY c.relname,i.indexrelid)
      FROM pg_index i JOIN pg_class c ON c.oid=i.indrelid JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname=${literal(schema)} AND c.relname IN (${names})),
    'columns',(SELECT jsonb_agg(jsonb_build_array(c.relname,a.attname,
      format_type(a.atttypid,a.atttypmod),a.attnotnull,pg_get_expr(d.adbin,d.adrelid))
      ORDER BY c.relname,a.attnum) FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid
      JOIN pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_attrdef d
      ON d.adrelid=c.oid AND d.adnum=a.attnum
      WHERE n.nspname=${literal(schema)} AND c.relname IN (${names})
        AND a.attnum>0 AND NOT a.attisdropped)) AS state`;
}

async function clone(client, metadata, schema) {
  const ns = quote(schema);
  const move = text => text.replace(/\bpublic\./g, ns + ".");
  await client.query(`CREATE SCHEMA ${ns}`);
  for (const e of metadata.enums) {
    await client.query(`CREATE TYPE ${ns}.${quote(e.name)} AS ENUM (${e.labels.map(literal).join(",")})`);
  }
  for (const t of metadata.tables) {
    const columns = t.columns.map(c => `${quote(c.name)} ${move(c.type)}${
      c.generated ? ` GENERATED ALWAYS AS (${move(c.default)}) STORED`
        : c.default ? " DEFAULT " + move(c.default) : ""}${c.notNull ? " NOT NULL" : ""}`);
    const constraints = t.constraints.filter(c => c.type !== "f").map(c =>
      `CONSTRAINT ${quote(c.name)} ${move(c.definition)}`);
    await client.query(`CREATE TABLE ${ns}.${quote(t.name)} (${[...columns,...constraints].join(",")})`);
    for (const index of t.indexes ?? []) await client.query(move(index));
    const writable = t.columns.filter(c => !c.generated);
    const cols = writable.map(c => quote(c.name)).join(",");
    // Fresh enums are different PostgreSQL types, despite identical labels.
    // Cast only those labels through text; numeric/JSON values stay native.
    const projection = writable.map(c => metadata.enums.some(e => c.type === "public." + e.name)
      ? `${quote(c.name)}::text::${move(c.type)}` : quote(c.name)).join(",");
    // Actual values remain entirely inside PostgreSQL; no data serialization.
    await client.query(`INSERT INTO ${ns}.${quote(t.name)} (${cols}) SELECT ${projection} FROM public.${quote(t.name)}`);
  }
  for (const t of metadata.tables) for (const c of t.constraints.filter(c => c.type === "f")) {
    await client.query(`ALTER TABLE ${ns}.${quote(t.name)} ADD CONSTRAINT ${quote(c.name)} ${move(c.definition)}`);
  }
}

function insert(client, schema, table, row, suffix = "") {
  const entries = Object.entries(row);
  return client.query(`INSERT INTO ${quote(schema)}.${quote(table)}
    (${entries.map(([k]) => quote(k)).join(",")})
    VALUES (${entries.map((_,i) => "$" + (i+1)).join(",")}) ${suffix}`,
    entries.map(([,v]) => v));
}

async function fixtures(client, schema) {
  const f = {
    org: randomUUID(), foreignOrg: randomUUID(), owner: randomUUID(), admin: randomUUID(),
    member: randomUUID(), company: randomUUID(), sibling: randomUUID(), foreignCompany: randomUUID(),
    integration: randomUUID(), siblingIntegration: randomUUID(), foreignIntegration: randomUUID(),
    realm: "rehearsal-" + randomUUID(), siblingRealm: "rehearsal-" + randomUUID(),
    foreignRealm: "rehearsal-" + randomUUID(),
  };
  f.source = hash(f.realm); f.siblingSource = hash(f.siblingRealm);
  for (const id of [f.org, f.foreignOrg]) await insert(client,schema,"organizations",{id,name:"Synthetic rehearsal firm"});
  for (const id of [f.owner,f.admin,f.member]) await insert(client,schema,"users",{id,clerk_id:"synthetic-rehearsal-"+id});
  for (const [user_id,role] of [[f.owner,"OWNER"],[f.admin,"ADMIN"],[f.member,"MEMBER"]]) {
    await insert(client,schema,"organization_memberships",{user_id,organization_id:f.org,role});
  }
  for (const [id,organization_id,integration,realm] of [
    [f.company,f.org,f.integration,f.realm],[f.sibling,f.org,f.siblingIntegration,f.siblingRealm],
    [f.foreignCompany,f.foreignOrg,f.foreignIntegration,f.foreignRealm]]) {
    await insert(client,schema,"companies",{id,organization_id,name:"Synthetic rehearsal company"});
    await insert(client,schema,"integrations",{id:integration,company_id:id,provider:"QUICKBOOKS_ONLINE",name:"Synthetic QBO"});
    await insert(client,schema,"qbo_connections",{company_id:id,integration_id:integration,realm_id:realm,
      encrypted_access_token:"synthetic-not-a-credential",encrypted_refresh_token:"synthetic-not-a-credential",
      access_token_expires_at:"2030-01-01",refresh_token_expires_at:"2030-02-01"});
  }
  await insert(client,schema,"financial_report_snapshots",{
    company_id:f.company,organization_id:f.org,integration_id:f.integration,source_identity:f.source,
    month:"2026-09",initiated_by_user_id:f.owner,
    payload:'{"schemaVersion":1,"rehearsalSentinel":true,"exactNumber":1000000000000000.12345678}',
  });
  return f;
}

module.exports = { quote, literal, hash, splitSql, catalog, stateSql, clone, insert, fixtures };
