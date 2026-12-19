// Preparation/verification only. No pg import, connection, or shared executor.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const H = require("./statement-rehearsal-helpers.cjs");
const root = path.resolve(__dirname, "../../..");
const version = "financial-phase2a-worker-safety-001";
const directory = path.join(root, "lib/db/migrations/prepared", version);
const sourceHashes = {
  "phase-2a-financial-statements.corrected.proposed.sql": "9aa325a67d3ca5d36ec3aab748be67b631571436e0fcc25d097e8165fe9f8ed0",
  "financial-worker-safety.proposed.sql": "058f36d525b3a8967d44b6b2856f894911430b5a21bdba34bb83834e32d5f1ad",
};
function approvedBody(name, hash) {
  const text = fs.readFileSync(path.join(root, "docs/sql", name), "utf8");
  assert.equal(H.hash(text), hash, "Original reviewed proposal changed: " + name);
  const statements = H.splitSql(text);
  assert.equal(statements[0], "BEGIN;");
  assert.equal(statements[1], "SET LOCAL lock_timeout = '5s';");
  assert.equal(statements[2], "SET LOCAL statement_timeout = '30s';");
  assert.match(statements[3], /^DO \$[a-z_]+\$[\s\S]*RAISE EXCEPTION/);
  assert.equal(statements.at(-1), "ROLLBACK;");
  const body = statements.slice(4, -1);
  assert(body.every(s => /^CREATE (?:DOMAIN|TABLE|(?:UNIQUE )?INDEX|FUNCTION|(?:CONSTRAINT )?TRIGGER) /.test(s)),
    "Candidate may contain only approved top-level CREATE statements");
  return body;
}
function build() {
  const [base, worker] = Object.entries(sourceHashes).map(([name, hash]) => approvedBody(name, hash));
  assert.equal(base.length, 30); assert.equal(worker.length, 4);
  // No additional SQL/audit table/privilege change. Original CREATE bodies/order
  // stay byte-identical to splitSql's reviewed statements, including function bodies.
  return [
    `-- Prepared development migration ${version}. NOT approved for shared execution.`,
    "-- Generated from the two reviewed SHA-256-pinned proposals; originals unchanged.",
    ...Object.entries(sourceHashes).map(([name, hash]) => `-- ${name}: ${hash}`),
    "-- One transaction, one timeout pair, base CREATEs then worker CREATEs.",
    "-- No automatic startup, post-merge, Drizzle journal or deployment registration.",
    "BEGIN;",
    "SET LOCAL lock_timeout = '5s';",
    "SET LOCAL statement_timeout = '30s';",
    ...base, ...worker,
    "COMMIT;", "",
  ].join("\n");
}
function verifyContent(sql, manifest) {
  assert.equal(manifest.version, version);
  assert.deepEqual(manifest.original_proposal_sha256, sourceHashes);
  assert.equal(sql, build(), "Candidate differs from exact approved-body combination");
  assert.equal(H.hash(sql), manifest.sha256, "Candidate checksum mismatch");
  const statements = H.splitSql(sql);
  assert.equal(statements.length, 38);
  assert.equal(statements.filter(s => s === "BEGIN;").length, 1);
  assert.equal(statements.filter(s => s === "COMMIT;").length, 1);
  assert(!statements.some(s => /^(ALTER|DROP|TRUNCATE|INSERT|UPDATE|DELETE|GRANT|REVOKE|DO)\b/.test(s)));
  return { sql, manifest, statements };
}
function verify() {
  return verifyContent(
    fs.readFileSync(path.join(directory, "migration.sql"), "utf8"),
    JSON.parse(fs.readFileSync(path.join(directory, "manifest.json"), "utf8")),
  );
}
function prepare() {
  const sql = build(), sha256 = H.hash(sql);
  const manifest = {
    version, sha256, file: "migration.sql", purpose: "prepared development-only candidate",
    original_proposal_sha256: sourceHashes,
    top_level_statements: 38, approved_create_statements: 34,
    transaction: "single BEGIN/COMMIT; lock_timeout 5s; statement_timeout 30s per statement",
    shared_database_approval: false,
    auto_registered: false,
    audit_strategy: "external version-controlled per-attempt JSON records; no added database DDL",
  };
  fs.mkdirSync(directory, { recursive: true });
  // Fail closed on an existing different artifact, rather than quietly revise it.
  for (const [name, content] of Object.entries({
    "migration.sql": sql, "manifest.json": JSON.stringify(manifest, null, 2) + "\n",
    "SHA256SUMS": `${sha256}  migration.sql\n`,
  })) {
    const file = path.join(directory, name);
    if (fs.existsSync(file)) assert.equal(fs.readFileSync(file, "utf8"), content, name + " already exists with different content");
    else fs.writeFileSync(file, content, { flag: "wx" });
  }
  const file = path.join(directory, "audit/shared-development.not-executed.json");
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({
      audit_format: 1, version, sha256, target: "shared-development",
      recorded_at: new Date().toISOString(), execution_timestamp: null, completed_at: null,
      outcome: "NOT_EXECUTED", commit_acknowledged: false,
      approval: "Preparation and isolated verification only; shared execution not authorized",
    }, null, 2) + "\n", { flag: "wx" });
  }
  return verify();
}
function recordIsolatedAudit(record) {
  const { manifest } = verify();
  assert.equal(record.target, "isolated-disposable-postgresql");
  assert(record.execution_timestamp);
  assert(["STARTED", "VERIFIED_ISOLATED", "VERIFICATION_FAILED"].includes(record.outcome));
  const entry = { ...record, audit_format: 1, version, sha256: manifest.sha256, recorded_at: new Date().toISOString() };
  const file = path.join(directory, "audit", `isolated-${require("node:crypto").randomUUID()}.json`);
  fs.writeFileSync(file, JSON.stringify(entry, null, 2) + "\n", { flag: "wx" });
  return path.relative(root, file);
}
module.exports = { version, directory, sourceHashes, build, verify, verifyContent, recordIsolatedAudit };
if (require.main === module) {
  const result = process.argv.includes("--prepare") ? prepare() : verify();
  console.log(JSON.stringify({ version, sha256: result.manifest.sha256, statements: result.statements.length, sharedExecution: false }, null, 2));
}
