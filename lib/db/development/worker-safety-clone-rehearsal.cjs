// Explicit approval required. Private Unix-socket PostgreSQL only; no env DB URL.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { Client, Pool } = require("pg");
const esbuild = require("../../../artifacts/api-server/node_modules/esbuild");
const { generateDrizzleJson, generateMigration } = require("drizzle-kit/api");
const H = require("./statement-rehearsal-helpers.cjs");
const root = path.resolve(__dirname, "../../..");
const qualityOnly = process.argv.includes("--quality-only");
const candidateOnly = process.argv.includes("--candidate-only");
const preparedCandidate = process.argv.includes("--prepared-candidate")
  ? require("./financial-migration-candidate.cjs").verify() : null;
const output = path.join(root, "generated-artifacts",
  preparedCandidate ? "financial-final-candidate-rehearsal" : "financial-worker-pg-rehearsal",
  ...(qualityOnly ? ["quality-followup"] : candidateOnly ? ["candidate-followup"] : []));
const hashes = {
  "phase-2a-financial-statements.corrected.proposed.sql": "9aa325a67d3ca5d36ec3aab748be67b631571436e0fcc25d097e8165fe9f8ed0",
  "financial-worker-safety.proposed.sql": "058f36d525b3a8967d44b6b2856f894911430b5a21bdba34bb83834e32d5f1ad",
};
const env = { PATH: process.env.PATH, HOME: os.homedir(), LANG: "C.UTF-8", LC_ALL: "C.UTF-8", TZ: "UTC" };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const report = { hashes, baseline: "Offline reconstruction of 18 repository tables plus synthetic fixtures; not a live-data clone",
  sharedDatabaseConnections: 0, liveQboCalls: 0, results: [], errors: [], cleanup: false };
if (preparedCandidate) report.candidate = {
  version: preparedCandidate.manifest.version, sha256: preparedCandidate.manifest.sha256,
  execution_timestamp: null, commit_acknowledged: false,
};
let active = "setup";
function record(error) {
  const entry = { test: active, code: error.code, message: error.message, detail: error.detail,
    constraint: error.constraint, where: error.where, hint: error.hint, routine: error.routine };
  report.errors.push(entry);
}
async function test(name, work) {
  if (qualityOnly && !name.startsWith("Unsupported/unreconciled/")) return;
  if (candidateOnly && !/^(Exact candidate |Actual disconnect before candidate |Exact hash-pinned combined candidate )/.test(name)) return;
  active = name;
  try { await work(); report.results.push({ name, status: "PASS" }); console.log("PASS:", name); }
  catch (error) { report.results.push({ name, status: "FAIL", code: error.code, message: error.message, stack: error.stack }); console.error("FAIL:", name, error.message); }
}
async function rejects(work, pattern) {
  await assert.rejects(work, error => { assert.match(error.message, pattern); return true; });
}
function command(name, args) {
  return execFileSync(name, args, { env, encoding: "utf8", timeout: 120000 });
}
async function compile(source, resolveDir) {
  const built = await esbuild.build({ stdin: { contents: source, resolveDir, loader: "ts" },
    bundle: true, platform: "node", format: "cjs", packages: "external", write: false });
  const module = { exports: {} };
  new Function("require", "module", "exports", built.outputFiles[0].text)(require, module, module.exports);
  return module.exports;
}
async function run() {
  assert(process.argv.includes("--approved-isolated-clone"), "Explicit clone-only approval flag required");
  fs.mkdirSync(output, { recursive: true });
  // Hash both originals before starting any PostgreSQL instance.
  const proposals = Object.entries(hashes).map(([name, hash]) => {
    const text = fs.readFileSync(path.join(root, "docs/sql", name), "utf8");
    assert.equal(H.hash(text), hash, name + " approval hash mismatch");
    const sql = H.splitSql(text);
    assert.equal(sql[0], "BEGIN;"); assert.match(sql[3], /RAISE EXCEPTION/);
    assert.equal(sql.at(-1), "ROLLBACK;");
    const execution = sql.slice(0, 3).concat(sql.slice(4, -1), ["COMMIT;"]).join("\n") + "\n";
    fs.writeFileSync(path.join(output, name + ".clone-only.sql"), execution);
    return { name, execution, executionHash: H.hash(execution) };
  });
  report.executionCopies = proposals.map(({ name, executionHash }) => ({ name, executionHash }));
  const cluster = fs.mkdtempSync(path.join(os.tmpdir(), "cfo-worker-pg-private-"));
  fs.chmodSync(cluster, 0o700);
  const data = path.join(cluster, "data"), socket = path.join(cluster, "socket");
  fs.mkdirSync(socket, { mode: 0o700 });
  const config = { host: socket, port: 55441, user: "rehearsal", database: "postgres", ssl: false };
  let started = false, pool, admin;
  const clients = new Set();
  try {
    command("initdb", ["-D", data, "-U", "rehearsal", "--auth-local=trust", "--auth-host=reject", "--no-locale", "--encoding=UTF8"]);
    command("pg_ctl", ["-D", data, "-l", path.join(output, "postgres.log"),
      "-o", `-k ${socket} -p 55441 -c listen_addresses='' -c log_min_error_statement=error -c log_error_verbosity=verbose`, "-w", "start"]);
    started = true;
    const connect = async () => {
      const c = new Client(config); await c.connect(); clients.add(c);
      const query = c.query.bind(c);
      c.query = async (...args) => { try { return await query(...args); } catch (e) { record(e); throw e; } };
      return c;
    };
    admin = await connect();
    const identity = (await admin.query("SELECT current_setting('data_directory') directory,current_setting('listen_addresses') tcp,version() version")).rows[0];
    assert.equal(identity.directory, data); assert.equal(identity.tcp, "");
    report.server = identity;
    const schema = { ...await compile('export * from "./src/schema/index";', path.join(root, "lib/db")) };
    for (const name of ["financialSyncSchedulesTable", "financialSyncJobsTable", "financialStatementSnapshotsTable", "financialStatementLinesTable"]) delete schema[name];
    const baseline = generateDrizzleJson(schema);
    assert.equal(Object.keys(baseline.tables).length, 18);
    for (const sql of await generateMigration(generateDrizzleJson({}), baseline)) await admin.query(sql);
    const sentinel = await H.fixtures(admin, "public");
    const legacyBefore = (await admin.query("SELECT jsonb_agg(to_jsonb(s) ORDER BY id) data FROM financial_report_snapshots s")).rows[0].data;
    if (preparedCandidate) {
      await admin.query("BEGIN");
      const metadata = await H.catalog(admin);
      const before = (await admin.query(H.stateSql(metadata.tables, "public"))).rows[0].state;
      await admin.query("COMMIT");
      async function unchangedBaseline() {
        // pg_get_* and format_type qualify names according to search_path.
        // Match the pre-state serializer context instead of mistaking display
        // qualification changes for changed catalog objects.
        await admin.query("BEGIN");
        await admin.query("SET LOCAL search_path=pg_catalog");
        let state;
        try { state = (await admin.query(H.stateSql(metadata.tables, "public"))).rows[0].state; }
        finally { await admin.query("COMMIT"); }
        assert.deepEqual(state, before, "Legacy rows, columns, constraint/index OIDs or definitions changed");
      }
      await test("Exact candidate rolls back at every pre-COMMIT statement prefix; legacy OIDs/data unchanged", async () => {
        const prefixes = preparedCandidate.statements.slice(0, -1);
        for (let n = 1; n <= prefixes.length; n++) {
          try {
            await admin.query(prefixes.slice(0, n).join("\n"));
            await rejects(() => admin.query("SELECT 1/0"), /division by zero/);
          } finally { await admin.query("ROLLBACK"); }
          await unchangedBaseline();
          const remaining = (await admin.query(`SELECT
            (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
             WHERE n.nspname='public' AND c.relname IN
             ('financial_sync_schedules','financial_sync_jobs','financial_statement_snapshots','financial_statement_lines')) +
            (SELECT count(*) FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
             WHERE n.nspname='public' AND t.typtype='d') +
            (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
             WHERE n.nspname='public') AS remaining`)).rows[0].remaining;
          assert.equal(remaining, "0");
        }
        report.interruptedCandidatePrefixes = prefixes.length;
      });
      await test("Actual disconnect before candidate COMMIT leaves no installation", async () => {
        const c = await connect();
        const pid = (await c.query("SELECT pg_backend_pid() pid")).rows[0].pid;
        await c.query(preparedCandidate.statements.slice(0, -1).join("\n"));
        await c.end(); clients.delete(c);
        let ended = false;
        for (let n = 0; n < 50; n++) {
          ended = (await admin.query("SELECT count(*) FROM pg_stat_activity WHERE pid=$1", [pid])).rows[0].count === "0";
          if (ended) break;
          await sleep(20);
        }
        assert(ended, "Disconnected transaction still present");
        assert.equal((await admin.query("SELECT to_regclass('public.financial_sync_jobs') IS NULL absent")).rows[0].absent, true);
        await unchangedBaseline();
      });
      await test("Exact hash-pinned combined candidate commits once and preserves all legacy baseline state", async () => {
        require("./financial-migration-candidate.cjs").verify();
        report.candidate.execution_timestamp = new Date().toISOString();
        report.candidate.started_audit = require("./financial-migration-candidate.cjs").recordIsolatedAudit({
          target: "isolated-disposable-postgresql",
          execution_timestamp: report.candidate.execution_timestamp,
          completed_at: null, commit_acknowledged: false, outcome: "STARTED",
        });
        await admin.query(preparedCandidate.sql);
        report.candidate.commit_acknowledged = true;
        report.candidate.completed_at = new Date().toISOString();
        await unchangedBaseline();
      });
      // A failed installation test must not silently proceed as if installed.
      assert(report.candidate.commit_acknowledged, "Prepared candidate was not committed");
    } else {
      for (const p of proposals) await admin.query(p.execution);
    }
    report.schemaInstalled = true;
    pool = new Pool({ ...config, max: 8 });
    pool.on("error", record);
    pool.on("connect", c => {
      const query = c.query.bind(c);
      c.query = (...args) => {
        const result = query(...args);
        return result?.catch ? result.catch(e => { record(e); throw e; }) : result;
      };
    });
    const fixtureSource = fs.readFileSync(path.join(root, "artifacts/cfo-reporting/lib/financial/worker/worker.test.ts"), "utf8");
    const fixtureFn = fixtureSource.slice(fixtureSource.indexOf("function bundle("), fixtureSource.indexOf("// Explicit MODEL"));
    const { FinancialWorker, PostgresWorkerStore, bundle } = await compile(`
      import { expectedPeriods, type Statement } from "./bundle";
      import type { Job } from "./policy";
      export { FinancialWorker } from "./service";
      export { PostgresWorkerStore } from "./postgres-store";
      ${fixtureFn}
      export { bundle };
    `, path.join(root, "artifacts/cfo-reporting/lib/financial/worker"));
    const store = new PostgresWorkerStore(pool), worker = new FinancialWorker(store);
    async function capturedTransaction(work) {
      let current;
      const captured = new PostgresWorkerStore({ connect: async () => {
        current = await pool.connect();
        return current;
      } });
      return captured.transaction(t => work(t, current));
    }
    async function setup(type = "PROFIT_AND_LOSS", max = 3) {
      const f = await H.fixtures(admin, "public"), id = randomUUID();
      await H.insert(admin, "public", "financial_sync_jobs", { id, batch_id: randomUUID(),
        organization_id: f.org, company_id: f.company, integration_id: f.integration, source_identity: f.source,
        statement_type: type, reporting_month: "2026-09-01", requested_by_user_id: f.owner,
        trigger_kind: "MANUAL", request_key: H.hash(randomUUID()), max_attempts: max });
      const clerk = "synthetic-rehearsal-" + f.owner;
      return { ...f, id, clerk, bundle: bundle({ statementType: type, reportingMonth: "2026-09-01", accountingBasis: "Accrual" }) };
    }
    const row = async f => (await admin.query("SELECT * FROM financial_sync_jobs WHERE id=$1", [f.id])).rows[0];
    const history = async f => (await admin.query(`SELECT jsonb_agg(to_jsonb(s) ORDER BY id) data FROM financial_statement_snapshots s WHERE company_id=$1`, [f.company])).rows[0].data;
    async function rawClaim(c, f, ms = 120000, advance = true) {
      return (await c.query(`UPDATE financial_sync_jobs SET status='RUNNING',
        accounting_basis='Accrual',attempt_count=attempt_count+1,lease_generation=lease_generation+$3,
        lease_id=$2,lease_expires_at=clock_timestamp()+$4::integer*interval '1 millisecond',
        started_at=clock_timestamp(),finished_at=NULL WHERE id=$1 RETURNING *`,
      [f.id, randomUUID(), advance ? 1 : 0, ms])).rows[0];
    }
    function token(r) { return { id: r.lease_id, generation: BigInt(r.lease_generation), attempt: r.attempt_count }; }
    async function tx(work) {
      const c = await connect();
      await c.query("BEGIN");
      try { const result = await work(c); await c.query("COMMIT"); return result; }
      catch (e) { await c.query("ROLLBACK"); throw e; }
      finally { await c.end(); clients.delete(c); }
    }
    const finishSql = `UPDATE financial_sync_jobs SET status=$2,lease_id=NULL,lease_expires_at=NULL,
      finished_at=CASE WHEN $2 IN ('SUCCEEDED','FAILED','CANCELLED') THEN clock_timestamp() ELSE NULL END WHERE id=$1`;
    await test("Functions/triggers installed and enabled; base domains and six-column FK retained", async () => {
      const r = await admin.query(`SELECT t.tgname,t.tgenabled FROM pg_trigger t WHERE NOT t.tgisinternal AND t.tgname IN
        ('fin_job_worker_state_guard','fin_job_success_bundle','fin_snapshot_seal')`);
      assert.equal(r.rowCount, 3); assert(r.rows.every(r => r.tgenabled === "O"));
      assert.equal((await admin.query(`SELECT count(*) FROM pg_constraint WHERE conrelid='financial_statement_lines'::regclass
        AND contype='f' AND cardinality(conkey)=6`)).rows[0].count, "1");
      assert.equal((await admin.query(`SELECT count(*) FROM pg_type WHERE typname IN ('financial_source_amount','financial_calculated_amount') AND typtype='d'`)).rows[0].count, "2");
    });
    await test("Two independent PostgreSQL connections contend for one job; only one lease", async () => {
      const f = await setup(), a = await connect(), b = await connect();
      try {
        assert.notEqual((await a.query("SELECT pg_backend_pid() pid")).rows[0].pid, (await b.query("SELECT pg_backend_pid() pid")).rows[0].pid);
        await a.query("BEGIN"); await a.query("SELECT id FROM financial_sync_jobs WHERE id=$1 FOR UPDATE", [f.id]);
        assert.equal((await b.query("SELECT id FROM financial_sync_jobs WHERE id=$1 FOR UPDATE SKIP LOCKED", [f.id])).rowCount, 0);
        assert.equal(await worker.claim(f.clerk, f.id, "Accrual"), null);
        await a.query("ROLLBACK");
        const results = await Promise.all([worker.claim(f.clerk, f.id, "Accrual"), worker.claim(f.clerk, f.id, "Accrual")]);
        assert.equal(results.filter(Boolean).length, 1);
        assert.equal((await row(f)).lease_generation, "1");
      } finally { await a.end(); await b.end(); clients.delete(a); clients.delete(b); }
    });
    await test("Same-company parallel jobs cannot both run", async () => {
      const f = await setup();
      const second = randomUUID();
      await H.insert(admin, "public", "financial_sync_jobs", { id: second, batch_id: randomUUID(), organization_id: f.org,
        company_id: f.company, integration_id: f.integration, source_identity: f.source, statement_type: "BALANCE_SHEET",
        reporting_month: "2026-09-01", requested_by_user_id: f.owner, trigger_kind: "MANUAL", request_key: H.hash(randomUUID()) });
      const results = await Promise.allSettled([worker.claim(f.clerk, f.id, "Accrual"), worker.claim(f.clerk, second, "Accrual")]);
      assert.equal(results.filter(r => r.status === "fulfilled" && r.value).length, 1);
      assert.equal((await admin.query("SELECT count(*) FROM financial_sync_jobs WHERE company_id=$1 AND status='RUNNING'", [f.company])).rows[0].count, "1");
    });
    await test("Expired reclaim advances generation/attempt and rejects old token", async () => {
      const f = await setup(), first = await rawClaim(admin, f, 40); await sleep(65);
      await rejects(() => worker.publish(f.clerk, f.id, token(first), f.bundle), /STALE|EXPIRED/);
      const next = await worker.claim(f.clerk, f.id, "Accrual");
      assert.equal(next.generation, 2n); assert.equal(next.attempt, 2); assert.notEqual(next.id, first.lease_id);
      await rejects(() => worker.fail(f.clerk, f.id, token(first), "RETRYABLE"), /STALE|EXPIRED/);
    });
    await test("Trigger rejects nonadvancing generation, lease edits, and terminal restarts", async () => {
      const f = await setup();
      await rejects(() => rawClaim(admin, f, 120000, false), /fresh, advancing/);
      const lease = await worker.claim(f.clerk, f.id, "Accrual");
      await rejects(() => admin.query("UPDATE financial_sync_jobs SET lease_id=$2 WHERE id=$1", [f.id, randomUUID()]), /fresh, advancing/);
      await worker.fail(f.clerk, f.id, lease, "CANCELLED");
      await rejects(() => rawClaim(admin, f), /fresh, advancing/);
    });
    await test("Retry backoff, fresh generation and max-attempt terminal failure", async () => {
      const f = await setup("BALANCE_SHEET", 2);
      let lease = await worker.claim(f.clerk, f.id, "Accrual");
      await worker.fail(f.clerk, f.id, lease, "RETRYABLE");
      assert.equal((await row(f)).status, "RETRY_WAIT");
      assert.equal(await worker.claim(f.clerk, f.id, "Accrual"), null);
      await sleep(1050); lease = await worker.claim(f.clerk, f.id, "Accrual");
      assert.equal(lease.generation, 2n);
      await worker.fail(f.clerk, f.id, lease, "RETRYABLE");
      assert.equal((await row(f)).status, "FAILED");
      assert.equal(await worker.claim(f.clerk, f.id, "Accrual"), null);
      await rejects(() => admin.query("UPDATE financial_sync_jobs SET max_attempts=3 WHERE id=$1", [f.id]), /budget is immutable/);
    });
    await test("Expired exhausted attempt closes FAILED without another lease", async () => {
      const f = await setup("BALANCE_SHEET", 1); await rawClaim(admin, f, 30); await sleep(60);
      assert.equal(await worker.claim(f.clerk, f.id, "Accrual"), null);
      const r = await row(f); assert.equal(r.status, "FAILED"); assert.equal(r.attempt_count, 1); assert.equal(r.lease_generation, "1");
    });
    await test("Reconnect explicit resume preserves budget and advances on fresh claim", async () => {
      const f = await setup(), lease = await worker.claim(f.clerk, f.id, "Accrual");
      await worker.fail(f.clerk, f.id, lease, "RECONNECT_REQUIRED"); await worker.resume(f.clerk, f.id);
      const next = await worker.claim(f.clerk, f.id, "Accrual");
      assert.equal(next.generation, 2n); assert.equal(next.attempt, 2);
    });
    await test("Current MEMBER/revoked/foreign/requester mismatch cannot claim or publish", async () => {
      const f = await setup(), lease = await worker.claim(f.clerk, f.id, "Accrual");
      assert.equal(await worker.claim("synthetic-rehearsal-" + f.member, f.id, "Accrual"), null);
      assert.equal(await worker.claim("synthetic-rehearsal-" + f.admin, f.id, "Accrual"), null);
      const foreign = await setup();
      assert.equal(await worker.claim(foreign.clerk, f.id, "Accrual"), null);
      await admin.query("UPDATE organization_memberships SET role='MEMBER' WHERE user_id=$1 AND organization_id=$2", [f.owner, f.org]);
      await rejects(() => worker.publish(f.clerk, f.id, lease, f.bundle), /WORKER_BUSY/);
      await admin.query("DELETE FROM organization_memberships WHERE user_id=$1 AND organization_id=$2", [f.owner, f.org]);
      assert.equal(await worker.claim(f.clerk, f.id, "Accrual"), null);
      assert.equal(await history(f), null);
    });
    await test("Current ADMIN original requester is permitted", async () => {
      const f = await setup("BALANCE_SHEET");
      await admin.query("UPDATE organization_memberships SET role='ADMIN' WHERE user_id=$1 AND organization_id=$2", [f.owner, f.org]);
      const lease = await worker.claim(f.clerk, f.id, "Accrual"); assert(lease);
      await worker.publish(f.clerk, f.id, lease, f.bundle); assert.equal((await row(f)).status, "SUCCEEDED");
    });
    await test("Changed QBO source identity blocks claim/publication without reading credentials", async () => {
      const f = await setup(), lease = await worker.claim(f.clerk, f.id, "Accrual");
      await admin.query("UPDATE qbo_connections SET realm_id=$2 WHERE company_id=$1", [f.company, "changed-synthetic-" + randomUUID()]);
      await rejects(() => worker.publish(f.clerk, f.id, lease, f.bundle), /AUTHORITY_OR_SOURCE_CHANGED/);
      await rejects(() => worker.claim(f.clerk, f.id, "Accrual"), /AUTHORITY_OR_SOURCE_CHANGED/);
      assert.equal(await history(f), null);
    });
    await test("Authority/source rows locked during authorized publication prevent mid-transaction revocation", async () => {
      const f = await setup(), other = await connect();
      try {
        await other.query("SET lock_timeout='70ms'");
        await store.transaction(async t => {
          assert(await t.lockAuthorizedJob(f.clerk, f.id));
          await rejects(() => other.query("DELETE FROM organization_memberships WHERE user_id=$1 AND organization_id=$2", [f.owner, f.org]), /lock timeout/);
          await rejects(() => other.query("UPDATE qbo_connections SET realm_id='synthetic-change' WHERE company_id=$1", [f.company]), /lock timeout/);
        });
        await other.query("DELETE FROM organization_memberships WHERE user_id=$1 AND organization_id=$2", [f.owner, f.org]);
        assert.equal(await worker.claim(f.clerk, f.id, "Accrual"), null);
      } finally { await other.end(); clients.delete(other); }
    });
    await test("Complete reconciled P&L four-slot bundle publishes in actual PostgreSQL", async () => {
      const f = await setup(), lease = await worker.claim(f.clerk, f.id, "Accrual");
      await worker.publish(f.clerk, f.id, lease, f.bundle);
      assert.equal((await row(f)).status, "SUCCEEDED"); assert.equal((await history(f)).length, 4);
    });
    await test("Complete month-end Balance Sheet publishes in actual PostgreSQL", async () => {
      const f = await setup("BALANCE_SHEET"), lease = await worker.claim(f.clerk, f.id, "Accrual");
      await worker.publish(f.clerk, f.id, lease, f.bundle);
      assert.equal((await row(f)).status, "SUCCEEDED"); assert.equal((await history(f)).length, 1);
    });
    await test("Premature SUCCEEDED without snapshots rejected at deferred commit", async () => {
      const f = await setup(); await worker.claim(f.clerk, f.id, "Accrual");
      await rejects(() => tx(c => c.query(finishSql, [f.id, "SUCCEEDED"])), /complete reconciled attempt bundle/);
      assert.equal((await row(f)).status, "RUNNING");
    });
    await test("Partial P&L bundle cannot commit SUCCEEDED even after early snapshot seal", async () => {
      const f = await setup(), lease = await worker.claim(f.clerk, f.id, "Accrual");
      await rejects(() => store.transaction(async t => {
        const j = await t.lockAuthorizedJob(f.clerk, f.id); await t.writeBundle(j, lease, f.bundle.slice(0, 1));
        // Deliberate lower-layer bypass to exercise DB trigger, not service validation.
        await pool.query("SELECT 1");
        throw new Error("partial insert interruption");
      }), /partial insert interruption/);
      assert.equal(await history(f), null);
      await rejects(() => capturedTransaction(async (t, c) => {
        const j = await t.lockAuthorizedJob(f.clerk, f.id); await t.writeBundle(j, lease, f.bundle.slice(0, 1));
        await c.query("SET CONSTRAINTS fin_snapshot_seal IMMEDIATE");
        await c.query(finishSql, [f.id, "SUCCEEDED"]);
      }), /complete reconciled attempt bundle|COMMIT_OUTCOME_UNKNOWN/);
      assert.equal(await history(f), null);
    });
    await test("Failed refresh keeps prior successful snapshots and legacy history byte-for-byte", async () => {
      const f = await setup("BALANCE_SHEET"), lease = await worker.claim(f.clerk, f.id, "Accrual");
      await worker.publish(f.clerk, f.id, lease, f.bundle); const before = await history(f);
      const next = randomUUID();
      await H.insert(admin, "public", "financial_sync_jobs", { id: next, batch_id: randomUUID(), organization_id: f.org,
        company_id: f.company, integration_id: f.integration, source_identity: f.source, statement_type: "BALANCE_SHEET",
        reporting_month: "2026-09-01", requested_by_user_id: f.owner, trigger_kind: "MANUAL", request_key: H.hash(randomUUID()) });
      const l2 = await worker.claim(f.clerk, next, "Accrual");
      const invalid = structuredClone(f.bundle); invalid[0].lines[0].reportedAmount = "999";
      await rejects(() => worker.publish(f.clerk, next, l2, invalid), /RECONCIL|CONTROL|EQUATION/);
      await worker.fail(f.clerk, next, l2, "RECONCILIATION_FAILED");
      assert.deepEqual(await history(f), before);
      const legacy = (await admin.query("SELECT payload FROM financial_report_snapshots WHERE company_id=$1", [sentinel.company])).rows[0].payload;
      assert.equal(legacy.rehearsalSentinel, true);
    });
    await test("Inserted bundle followed by interrupted transaction rolls back snapshots, lines and sync run", async () => {
      const f = await setup(), lease = await worker.claim(f.clerk, f.id, "Accrual");
      await rejects(() => store.transaction(async t => {
        const j = await t.lockAuthorizedJob(f.clerk, f.id);
        await t.writeBundle(j, lease, f.bundle); await t.assertComplete(j, lease, f.bundle);
        throw new Error("simulated process interruption before final completion");
      }), /simulated process interruption/);
      assert.equal(await history(f), null);
      assert.equal((await admin.query("SELECT count(*) FROM sync_runs WHERE company_id=$1", [f.company])).rows[0].count, "0");
      assert.equal((await row(f)).status, "RUNNING");
    });
    await test("Expiry during publication rolls back already-inserted bundle", async () => {
      const f = await setup("BALANCE_SHEET"), r = await rawClaim(admin, f, 250), lease = token(r);
      await rejects(() => store.transaction(async t => {
        const j = await t.lockAuthorizedJob(f.clerk, f.id);
        await t.writeBundle(j, lease, f.bundle); await t.assertComplete(j, lease, f.bundle);
        await sleep(300); await t.finish(j, lease, "SUCCEEDED", null, 0);
      }), /STALE_OR_EXPIRED_LEASE|current lease/);
      assert.equal(await history(f), null); assert.equal((await row(f)).status, "RUNNING");
    });
    await test("Deferred success check rejects expiry before final validation", async () => {
      const f = await setup("BALANCE_SHEET"), r = await rawClaim(admin, f, 250), lease = token(r);
      await rejects(() => store.transaction(async t => {
        const j = await t.lockAuthorizedJob(f.clerk, f.id);
        await t.writeBundle(j, lease, f.bundle); await t.assertComplete(j, lease, f.bundle);
        await t.finish(j, lease, "SUCCEEDED", null, 0); await sleep(300);
      }), /COMMIT_OUTCOME_UNKNOWN/);
      assert.equal((await row(f)).status, "RUNNING"); assert.equal(await history(f), null);
    });
    await test("Early final validation then expiry allows already-locked commit, never concurrent takeover", async () => {
      const f = await setup("BALANCE_SHEET"), r = await rawClaim(admin, f, 250), lease = token(r);
      await capturedTransaction(async (t, current) => {
        const j = await t.lockAuthorizedJob(f.clerk, f.id);
        await t.writeBundle(j, lease, f.bundle); await t.assertComplete(j, lease, f.bundle);
        await t.finish(j, lease, "SUCCEEDED", null, 0);
        await current.query("SET CONSTRAINTS fin_job_success_bundle IMMEDIATE");
        // Same private transaction through captured client; no application change.
        // A separate connection cannot SET this transaction's constraint mode.
        const c = await connect();
        try { await sleep(300); assert.equal((await c.query("SELECT id FROM financial_sync_jobs WHERE id=$1 FOR UPDATE SKIP LOCKED", [f.id])).rowCount, 0); }
        finally { await c.end(); clients.delete(c); }
      });
      assert.equal((await row(f)).status, "SUCCEEDED");
    });
    await test("Existing published snapshot and line UPDATE/DELETE are rejected", async () => {
      const f = await setup("BALANCE_SHEET"), l = await worker.claim(f.clerk, f.id, "Accrual");
      await worker.publish(f.clerk, f.id, l, f.bundle);
      for (const sql of ["UPDATE financial_statement_snapshots SET parser_version=parser_version WHERE company_id=$1",
        "DELETE FROM financial_statement_snapshots WHERE company_id=$1",
        "UPDATE financial_statement_lines SET source_name=source_name WHERE company_id=$1",
        "DELETE FROM financial_statement_lines WHERE company_id=$1"]) {
        await rejects(() => admin.query(sql, [f.company]), /immutable|append.only/i);
      }
    });
    await test("Original SQL hashes and legacy sentinel history preserved", async () => {
      for (const [name, hash] of Object.entries(hashes)) assert.equal(H.hash(fs.readFileSync(path.join(root, "docs/sql", name), "utf8")), hash);
      const retained = (await admin.query("SELECT to_jsonb(s) data FROM financial_report_snapshots s WHERE company_id=$1", [sentinel.company])).rows[0].data;
      assert.deepEqual(retained, legacyBefore[0]);
    });
    await test("Database sealing independently rejects forged reconciliation amounts", async () => {
      for (const type of ["PROFIT_AND_LOSS", "BALANCE_SHEET"]) {
        const f = await setup(type), lease = await worker.claim(f.clerk, f.id, "Accrual");
        const forged = structuredClone(f.bundle);
        forged[0].lines[0].reportedAmount = "999";
        await rejects(() => store.transaction(async t => {
          const j = await t.lockAuthorizedJob(f.clerk, f.id);
          await t.writeBundle(j, lease, forged);
          await t.assertComplete(j, lease, forged);
        }), /net-income|do not reconcile/);
        assert.equal(await history(f), null); assert.equal((await row(f)).status, "RUNNING");
      }
    });
    await test("Unsupported/unreconciled/no-activity and incomplete bundles cannot succeed", async () => {
      const f = await setup(), lease = await worker.claim(f.clerk, f.id, "Accrual");
      for (const quality of ["UNSUPPORTED", "UNRECONCILED", "NO_ACTIVITY"]) {
        const b = structuredClone(f.bundle); b[0].qualityStatus = quality;
        await rejects(() => worker.publish(f.clerk, f.id, lease, b), /RECONCILIATION_REQUIRED/);
      }
      await rejects(() => worker.publish(f.clerk, f.id, lease, f.bundle.slice(0, 1)), /INCOMPLETE/);
      assert.equal(await history(f), null); assert.equal((await row(f)).status, "RUNNING");
    });
    await test("Cross-organization/company job scope rejected by actual foreign key", async () => {
      const f = await setup();
      await rejects(() => H.insert(admin, "public", "financial_sync_jobs", { batch_id: randomUUID(),
        organization_id: f.foreignOrg, company_id: f.company, integration_id: f.integration,
        source_identity: f.source, statement_type: "BALANCE_SHEET", reporting_month: "2026-09-01",
        requested_by_user_id: f.owner, trigger_kind: "MANUAL", request_key: H.hash(randomUUID()) }), /foreign key constraint/);
    });
    await test("Expired direct completion and stale snapshot writes rejected by PostgreSQL triggers", async () => {
      const f = await setup("BALANCE_SHEET"), r = await rawClaim(admin, f, 30);
      await sleep(60);
      await rejects(() => admin.query(finishSql, [f.id, "FAILED"]), /current lease/);
      await worker.claim(f.clerk, f.id, "Accrual");
      await rejects(() => store.transaction(async t => {
        const j = await t.lockAuthorizedJob(f.clerk, f.id);
        await t.writeBundle(j, token(r), f.bundle);
      }), /lease is not valid/);
      assert.equal(await history(f), null);
    });
    await test("Savepoint failure recovery and late-line insertion after early sealing preserve cardinality", async () => {
      const f = await setup("BALANCE_SHEET"), lease = await worker.claim(f.clerk, f.id, "Accrual");
      await capturedTransaction(async (t, c) => {
        const j = await t.lockAuthorizedJob(f.clerk, f.id);
        await t.writeBundle(j, lease, f.bundle); await t.assertComplete(j, lease, f.bundle);
        const snapshot = (await c.query("SELECT id FROM financial_statement_snapshots WHERE job_id=$1", [f.id])).rows[0].id;
        for (const ordinal of [0, f.bundle[0].lines.length]) {
          await c.query("SAVEPOINT late_line");
          await rejects(() => c.query(`INSERT INTO financial_statement_lines
            (snapshot_id,organization_id,company_id,integration_id,statement_type,line_ordinal,snapshot_expected_line_count,
              line_key,source_path,row_kind,qbo_account_id,source_name,section_code,reported_amount)
            VALUES($1,$2,$3,$4,'BALANCE_SHEET',$5,$6,$7,'synthetic-late','ACCOUNT','99','Late','Assets',1)`,
          [snapshot, f.org, f.company, f.integration, ordinal, f.bundle[0].lines.length, randomUUID()]), /constraint/);
          await c.query("ROLLBACK TO SAVEPOINT late_line"); await c.query("RELEASE SAVEPOINT late_line");
        }
        await t.finish(j, lease, "SUCCEEDED", null, 0);
      });
      assert.equal((await row(f)).status, "SUCCEEDED");
      assert.equal((await admin.query("SELECT count(*) FROM financial_statement_lines WHERE company_id=$1", [f.company])).rows[0].count, String(f.bundle[0].lines.length));
    });
    await test("Actual PostgreSQL backend termination before COMMIT leaves no partial history", async () => {
      const f = await setup("BALANCE_SHEET"), lease = await worker.claim(f.clerk, f.id, "Accrual");
      await assert.rejects(() => capturedTransaction(async (t, c) => {
        c.on("error", record);
        const j = await t.lockAuthorizedJob(f.clerk, f.id);
        await t.writeBundle(j, lease, f.bundle); await t.assertComplete(j, lease, f.bundle);
        const pid = (await c.query("SELECT pg_backend_pid() pid")).rows[0].pid;
        assert.equal((await admin.query("SELECT pg_terminate_backend($1) stopped", [pid])).rows[0].stopped, true);
        await t.now();
      }));
      assert.equal(await history(f), null); assert.equal((await row(f)).status, "RUNNING");
      assert.equal((await admin.query("SELECT count(*) FROM sync_runs WHERE company_id=$1", [f.company])).rows[0].count, "0");
    });
  } catch (error) {
    record(error); report.fatal = { message: error.message, stack: error.stack }; process.exitCode = 1;
  } finally {
    if (pool) await pool.end();
    for (const c of clients) await c.end().catch(() => {});
    if (started) command("pg_ctl", ["-D", data, "-m", "immediate", "-w", "stop"]);
    fs.rmSync(cluster, { recursive: true, force: true });
    report.cleanup = !fs.existsSync(cluster);
    report.passed = report.results.filter(t => t.status === "PASS").length;
    report.failed = report.results.filter(t => t.status === "FAIL").length;
    if (preparedCandidate && report.candidate.execution_timestamp) {
      report.auditRecord = require("./financial-migration-candidate.cjs").recordIsolatedAudit({
        target: "isolated-disposable-postgresql",
        started_audit: report.candidate.started_audit ?? null,
        execution_timestamp: report.candidate.execution_timestamp,
        completed_at: report.candidate.completed_at ?? null,
        commit_acknowledged: report.candidate.commit_acknowledged,
        outcome: report.failed || report.fatal ? "VERIFICATION_FAILED" : "VERIFIED_ISOLATED",
        verification_groups: report.results.length,
        passed: report.passed, failed: report.failed,
        interruption_prefixes: report.interruptedCandidatePrefixes ?? 0,
        cleanup: report.cleanup, shared_database_connections: 0, live_qbo_calls: 0,
      });
    }
    fs.writeFileSync(path.join(output, "results.json"), JSON.stringify(report, null, 2) + "\n");
    fs.writeFileSync(path.join(output, "postgresql-errors.json"), JSON.stringify(report.errors, null, 2) + "\n");
    console.log(JSON.stringify({ passed: report.passed, failed: report.failed, fatal: report.fatal?.message, cleanup: report.cleanup }));
    if (report.failed) process.exitCode = 1;
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
