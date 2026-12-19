const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const C = require("./financial-migration-candidate.cjs");
const H = require("./statement-rehearsal-helpers.cjs");
test("Candidate bytes, manifest, original hashes and checksum sidecar agree", () => {
  const { sql, manifest } = C.verify();
  assert.equal(sql, C.build());
  assert.equal(fs.readFileSync(path.join(C.directory, "SHA256SUMS"), "utf8"), H.hash(sql) + "  migration.sql\n");
  assert.deepEqual(manifest.original_proposal_sha256, C.sourceHashes);
});
test("Exactly one transaction and timeout pair; 30 base CREATEs then four worker CREATEs", () => {
  const { statements } = C.verify();
  assert.equal(statements.length, 38);
  assert.deepEqual(statements.slice(0, 3), ["BEGIN;", "SET LOCAL lock_timeout = '5s';", "SET LOCAL statement_timeout = '30s';"]);
  assert.equal(statements.at(-1), "COMMIT;");
  assert.match(statements[3], /^CREATE DOMAIN public.financial_source_amount /);
  assert.match(statements[33], /^CREATE FUNCTION public.financial_job_worker_state_guard/);
  assert.match(statements[36], /^CREATE CONSTRAINT TRIGGER fin_job_success_bundle/);
  assert(statements.slice(3, -1).every(s => /^CREATE /.test(s)));
});
test("Changed candidate bytes or an additional destructive statement are rejected even with recomputed checksum", () => {
  const { sql, manifest } = C.verify();
  for (const changed of [sql + "\n", sql.replace("COMMIT;", "DROP TABLE public.companies;\nCOMMIT;"),
    sql.replace("trunc(VALUE, 8)", "trunc(VALUE, 2)")]) {
    assert.throws(() => C.verifyContent(changed, { ...manifest, sha256: H.hash(changed) }), /exact approved-body/);
  }
});
test("Wrong manifest checksum/version/proposal pins fail closed", () => {
  const { sql, manifest } = C.verify();
  for (const changed of [{ ...manifest, sha256: "0".repeat(64) }, { ...manifest, version: "other" },
    { ...manifest, original_proposal_sha256: {} }]) assert.throws(() => C.verifyContent(sql, changed));
});
test("Shared development durable record says NOT_EXECUTED, never a fabricated execution timestamp", () => {
  const { manifest } = C.verify();
  const audit = JSON.parse(fs.readFileSync(path.join(C.directory, "audit/shared-development.not-executed.json"), "utf8"));
  assert.equal(audit.version, C.version); assert.equal(audit.sha256, manifest.sha256);
  assert.equal(audit.target, "shared-development"); assert.equal(audit.outcome, "NOT_EXECUTED");
  assert.equal(audit.execution_timestamp, null); assert.equal(audit.completed_at, null);
  assert.equal(audit.commit_acknowledged, false); assert.equal(manifest.auto_registered, false);
});
