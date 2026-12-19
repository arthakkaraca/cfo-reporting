// Standalone offline test entry; never imports Clerk auth or the application DB.
const path = require("node:path");
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { splitSql } = require("./statement-rehearsal-helpers.cjs");
const esbuild = require("../../../artifacts/api-server/node_modules/esbuild");
const root = path.resolve(__dirname, "../../..");
async function run() {
  const output = path.join(root, "generated-artifacts/financial-worker-safety");
  fs.mkdirSync(output, { recursive: true });
  const base = fs.readFileSync(path.join(root, "docs/sql/phase-2a-financial-statements.corrected.proposed.sql"), "utf8");
  assert.equal(crypto.createHash("sha256").update(base).digest("hex"),
    "9aa325a67d3ca5d36ec3aab748be67b631571436e0fcc25d097e8165fe9f8ed0");
  const proposal = fs.readFileSync(path.join(root, "docs/sql/financial-worker-safety.proposed.sql"), "utf8");
  const statements = splitSql(proposal);
  assert.equal(statements[0], "BEGIN;");
  assert.match(statements[3], /RAISE EXCEPTION 'REVIEW ONLY/);
  assert.equal(statements.at(-1), "ROLLBACK;");
  assert.equal(statements.filter(s => /^CREATE FUNCTION/.test(s)).length, 2);
  assert.equal(statements.filter(s => /^CREATE (?:CONSTRAINT )?TRIGGER/.test(s)).length, 2);
  assert(!statements.some(s => /^(?:ALTER TABLE|DROP|TRUNCATE|UPDATE|INSERT|DELETE)/.test(s)));
  const sqlHash = crypto.createHash("sha256").update(proposal).digest("hex");
  fs.writeFileSync(path.join(output, "proposal-review.json"), JSON.stringify({
    sqlHash, baseUnchanged: true, creates: 4, databaseConnections: 0,
    validation: "Static guard/shape only. PostgreSQL function bodies NOT compiled or executed.",
  }, null, 2) + "\n");
  const file = path.join(output, "worker-safety.test.cjs");
  await esbuild.build({
    entryPoints: [path.join(root, "artifacts/cfo-reporting/lib/financial/worker/worker.test.ts")],
    outfile: file, bundle: true, platform: "node", format: "cjs", packages: "external",
    plugins: [{ name: "no-live-adapters", setup(build) {
      build.onResolve({ filter: /^(@workspace\/db|pg|@clerk\/.*)$/ }, args => { throw new Error(`Offline tests cannot import ${args.path}`); });
    } }],
    banner: { js: "globalThis.fetch = () => { throw new Error('Network forbidden in worker safety tests'); };" },
  });
  const child = spawnSync(process.execPath, ["--test", file], {
    env: { PATH: process.env.PATH, NODE_ENV: "test", TZ: "UTC" },
    encoding: "utf8", timeout: 60000,
  });
  fs.writeFileSync(path.join(output, "test-results.txt"), child.stdout + child.stderr);
  process.stdout.write(child.stdout); process.stderr.write(child.stderr);
  if (child.error || child.status !== 0) throw child.error || new Error("Worker safety tests failed");
  console.log("PASS: proposal static guards; zero database execution; SHA-256", sqlHash);
}
run().catch(error => { console.error(error); process.exitCode = 1; });
