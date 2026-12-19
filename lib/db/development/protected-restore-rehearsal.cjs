// NO shared/source database connection exists in this program.
// Source export uses executeSql(environment=development); this program only
// creates protection material and restores/rehearses on a private Unix socket.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { Client } = require("pg");
const H = require("./statement-rehearsal-helpers.cjs");
const Candidate = require("./financial-migration-candidate.cjs");
const root = path.resolve(__dirname, "../../..");
const checksum = "1a070cb0f7b16724fc44deb43574aafcbf754b0a40ce7c9344fcce2647430152";
const context = "cfo-reporting/development-logical-backup/v1";
const env = { PATH: process.env.PATH, HOME: os.homedir(), LANG: "C.UTF-8", LC_ALL: "C.UTF-8", TZ: "UTC" };
const backupRoot = path.join(root, ".protected-backups");
function backupDirectory(id) {
  assert.match(id, /^[a-zA-Z0-9-]{20,100}$/);
  const directory = path.join(backupRoot, id);
  assert.equal(path.dirname(directory), backupRoot);
  return directory;
}
function initialize() {
  assert(process.env.SESSION_SECRET, "Workspace backup protection secret required");
  const id = new Date().toISOString().replace(/[:.]/g, "-") + "-" + crypto.randomUUID();
  fs.mkdirSync(backupRoot, { recursive: true, mode: 0o700 }); fs.chmodSync(backupRoot, 0o700);
  const directory = backupDirectory(id); fs.mkdirSync(directory, { mode: 0o700 });
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 3072,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem", cipher: "aes-256-cbc", passphrase: process.env.SESSION_SECRET },
  });
  // The private key is persisted only in passphrase-encrypted PKCS8 form.
  fs.writeFileSync(path.join(directory, "recipient.private.encrypted.pem"), privateKey, { mode: 0o400, flag: "wx" });
  fs.writeFileSync(path.join(directory, "recipient.public.pem"), publicKey, { mode: 0o400, flag: "wx" });
  console.log(JSON.stringify({ backupId: id, directory: path.relative(root, directory), publicKey }));
}
function command(name, args) { return execFileSync(name, args, { env, encoding: "utf8", timeout: 120000 }); }
async function connect(config) { const c = new Client(config); await c.connect(); return c; }
async function state(c, tables) {
  await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    await c.query("SET LOCAL search_path=pg_catalog");
    await c.query("SET LOCAL TimeZone='UTC'");
    const result = (await c.query(H.stateSql(tables, "public"))).rows[0].state;
    await c.query("COMMIT"); return result;
  } catch (e) { await c.query("ROLLBACK"); throw e; }
}
function logicalState(s) {
  const sorted = rows => rows.map(r => r.slice(1)).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return { data: s.data, columns: s.columns, constraints: sorted(s.constraints), indexes: sorted(s.indexes) };
}
async function rehearse(id) {
  assert(process.argv.includes("--approved-restored-database-rehearsal"));
  const candidate = Candidate.verify(); assert.equal(candidate.manifest.sha256, checksum);
  const directory = backupDirectory(id);
  const output = path.join(root, "generated-artifacts/protected-restore-rehearsal", id);
  fs.mkdirSync(output, { recursive: true });
  const archive = fs.readFileSync(path.join(directory, "database.logical.aes256gcm"));
  const envelope = JSON.parse(fs.readFileSync(path.join(directory, "encryption-envelope.json"), "utf8"));
  assert.equal(envelope.context, context);
  assert.equal(H.hash(archive), envelope.ciphertextSha256);
  assert(process.env.SESSION_SECRET);
  const privateKey = crypto.createPrivateKey({
    key: fs.readFileSync(path.join(directory, "recipient.private.encrypted.pem")),
    passphrase: process.env.SESSION_SECRET,
  });
  const key = crypto.privateDecrypt({ key: privateKey, oaepHash: "sha256",
    padding: crypto.constants.RSA_PKCS1_OAEP_PADDING }, Buffer.from(envelope.wrappedKey, "base64"));
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.iv, "hex"));
  decipher.setAAD(Buffer.from(context)); decipher.setAuthTag(Buffer.from(envelope.authTag, "hex"));
  // Authenticate the complete archive before executing any restored SQL.
  const plaintext = Buffer.concat([decipher.update(archive), decipher.final()]); key.fill(0);
  const backup = JSON.parse(plaintext.toString("utf8")); plaintext.fill(0);
  assert.equal(backup.format, "cfo-development-logical-sql-v1");
  assert.equal(backup.readOnly, true);
  assert.equal(backup.metadata.tables.length, 18);
  const report = { backupId: id, candidateSha256: checksum,
    backupDirectory: path.relative(root, directory), ciphertextSha256: envelope.ciphertextSha256,
    snapshotTimestamp: backup.snapshotTimestamp, backupPreserved: true,
    sourceRows: Object.fromEntries(Object.entries(backup.sourceState.data).map(([n, v]) => [n, v.rows])),
    checks: [], permissionErrors: [], sharedMigrationExecuted: false, sharedRoleChanges: 0,
    sourceDatabaseConnectionsInHarness: 0, liveQboCalls: 0, cleanup: false };
  let cluster, started = false, admin, role, active = "setup", startedAudit, executionTimestamp;
  async function check(name, work) {
    active = name; await work(); report.checks.push({ name, status: "PASS" }); console.log("PASS:", name);
  }
  try {
    await check("Protected backup checksum and complete AES-GCM authentication pass before restoration", async () => {
      assert.equal(fs.statSync(directory).mode & 0o777, 0o700);
      assert.equal(fs.statSync(path.join(directory, "recipient.private.encrypted.pem")).mode & 0o777, 0o400);
    });
    cluster = fs.mkdtempSync(path.join(os.tmpdir(), "cfo-real-restore-private-")); fs.chmodSync(cluster, 0o700);
    const data = path.join(cluster, "data"), socket = path.join(cluster, "socket");
    fs.mkdirSync(socket, { mode: 0o700 });
    const local = { host: socket, port: 55443, user: "restore_owner", database: "postgres", ssl: false };
    command("initdb", ["-D", data, "-U", local.user, "--auth-local=trust", "--auth-host=reject", "--no-locale", "--encoding=UTF8"]);
    command("pg_ctl", ["-D", data, "-l", path.join(cluster, "postgres.private.log"),
      "-o", `-k ${socket} -p 55443 -c listen_addresses='' -c log_min_error_statement=panic`, "-w", "start"]);
    started = true; admin = await connect(local);
    const identity = (await admin.query("SELECT current_setting('data_directory') directory,current_setting('listen_addresses') tcp")).rows[0];
    assert.equal(identity.directory, data); assert.equal(identity.tcp, "");
    await check("Consistent actual development logical backup restores into private PostgreSQL", async () => {
      await admin.query(backup.sql);
    });
    // Never put SQL or private row data into reports or error logs.
    backup.sql = null;
    const restored = await state(admin, backup.metadata.tables);
    await check("All 18 restored tables match source data fingerprints and logical schema", async () => {
      assert.deepEqual(logicalState(restored), logicalState(backup.sourceState));
    });
    await admin.query("CREATE ROLE financial_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS");
    await admin.query("REVOKE ALL ON SCHEMA public FROM PUBLIC");
    await admin.query("REVOKE ALL ON LANGUAGE plpgsql FROM PUBLIC");
    await admin.query("REVOKE ALL ON TYPE public.integration_provider,public.statement_report_type FROM PUBLIC");
    role = await connect({ ...local, user: "financial_migrator" });
    async function expectedFailure(name) {
      await check(name, async () => {
        let observed;
        try { await role.query(candidate.sql); } catch (e) {
          observed = e;
          report.permissionErrors.push({ test: name, sqlstate: e.code, message: e.message });
        } finally { await role.query("ROLLBACK"); }
        assert(observed, "Expected permission failure did not occur"); assert.equal(observed.code, "42501");
        assert.deepEqual(await state(admin, backup.metadata.tables), restored);
        assert.equal((await admin.query("SELECT to_regclass('public.financial_sync_jobs') IS NULL absent")).rows[0].absent, true);
      });
    }
    await expectedFailure("Restricted role with no grants rejects migration and rolls back (42501)");
    await admin.query("GRANT USAGE,CREATE ON SCHEMA public TO financial_migrator");
    await admin.query("GRANT USAGE ON LANGUAGE plpgsql TO financial_migrator");
    await admin.query("GRANT USAGE ON TYPE public.integration_provider,public.statement_report_type TO financial_migrator");
    const refs = [["users", "id"], ["companies", "id,organization_id"], ["integrations", "id,company_id,provider"], ["sync_runs", "id,company_id"]];
    for (const [t, c] of refs) await admin.query(`GRANT REFERENCES (${c}) ON public.${t} TO financial_migrator`);
    for (const [t, c] of refs) {
      await admin.query(`REVOKE REFERENCES (${c}) ON public.${t} FROM financial_migrator`);
      await expectedFailure(`Missing ${t} REFERENCES permission rejects and rolls back migration (42501)`);
      await admin.query(`GRANT REFERENCES (${c}) ON public.${t} TO financial_migrator`);
    }
    await check("Role has no superuser, inherited owner, database CREATE or legacy table SELECT/DML permissions", async () => {
      const privileges = (await role.query(`SELECT r.rolsuper,r.rolcreatedb,r.rolcreaterole,r.rolinherit,r.rolreplication,r.rolbypassrls,
        has_database_privilege(current_database(),'CREATE') database_create,
        has_table_privilege('public.companies','SELECT') old_select,
        has_table_privilege('public.companies','INSERT,UPDATE,DELETE,TRUNCATE') old_write,
        pg_has_role('restore_owner','MEMBER') owner_member FROM pg_roles r WHERE rolname=current_user`)).rows[0];
      assert(Object.values(privileges).every(v => v === false)); report.rolePrivileges = privileges;
    });
    executionTimestamp = new Date().toISOString();
    startedAudit = Candidate.recordIsolatedAudit({ target: "isolated-disposable-postgresql", execution_timestamp: executionTimestamp,
      outcome: "STARTED", commit_acknowledged: false, backup_id: id, role: "financial_migrator" });
    await check("Exact checksum-pinned candidate commits with restricted role on actual restored data", async () => {
      Candidate.verify(); assert.equal(H.hash(candidate.sql), checksum);
      await role.query(candidate.sql); report.commitAcknowledged = true;
    });
    await check("Existing company/organization records and all legacy row, key and index identities remain intact", async () => {
      assert.deepEqual(await state(admin, backup.metadata.tables), restored);
      report.companiesPreserved = backup.sourceState.data.companies.rows;
      report.organizationsPreserved = backup.sourceState.data.organizations.rows;
    });
    await check("All expected financial objects installed with no jobs, schedules or snapshots inserted", async () => {
      const objects = (await admin.query(`SELECT
        (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r'
          AND c.relname IN ('financial_sync_schedules','financial_sync_jobs','financial_statement_snapshots','financial_statement_lines')) tables,
        (SELECT count(*) FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public' AND t.typtype='d') domains,
        (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public') functions,
        (SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname='public' AND NOT t.tgisinternal AND t.tgenabled='O') triggers,
        (SELECT count(*) FROM financial_sync_jobs)+(SELECT count(*) FROM financial_sync_schedules)+
          (SELECT count(*) FROM financial_statement_snapshots)+(SELECT count(*) FROM financial_statement_lines) rows`)).rows[0];
      assert.deepEqual(objects, { tables: "4", domains: "2", functions: "7", triggers: "8", rows: "0" }); report.installedObjects = objects;
    });
  } catch (e) {
    // Do not leak assertion diffs, restored row DETAIL, SQL text or backup contents.
    report.failure = { test: active, sqlstate: e.code ?? null, errorType: e.name };
    console.error("FAIL:", active, e.code ?? e.name); process.exitCode = 1;
  } finally {
    for (const c of [role, admin]) if (c) await c.end().catch(() => {});
    if (started) { command("pg_ctl", ["-D", path.join(cluster, "data"), "-m", "immediate", "-w", "stop"]); started = false; }
    if (cluster) fs.rmSync(cluster, { recursive: true, force: true });
    report.cleanup = !cluster || !fs.existsSync(cluster);
    if (executionTimestamp) report.auditRecord = Candidate.recordIsolatedAudit({
      target: "isolated-disposable-postgresql", execution_timestamp: executionTimestamp, completed_at: new Date().toISOString(),
      outcome: report.failure ? "VERIFICATION_FAILED" : "VERIFIED_ISOLATED", commit_acknowledged: !!report.commitAcknowledged,
      started_audit: startedAudit, backup_id: id, role: "financial_migrator",
      cleanup: report.cleanup, existing_company_rows: report.companiesPreserved ?? null,
      existing_organization_rows: report.organizationsPreserved ?? null,
    });
    fs.writeFileSync(path.join(output, "results.json"), JSON.stringify(report, null, 2) + "\n");
    fs.writeFileSync(path.join(directory, "verification.json"), JSON.stringify({
      backupId: id, verifiedAt: new Date().toISOString(), checksPassed: report.checks.length,
      restoreVerified: report.checks.some(c => c.name.startsWith("All 18 restored")),
      restrictedMigrationVerified: !report.failure && !!report.commitAcknowledged,
      cleanup: report.cleanup, candidateSha256: checksum,
    }, null, 2) + "\n", { mode: 0o600 });
    console.log(JSON.stringify({ checksPassed: report.checks.length, failed: !!report.failure, backupPreserved: true, cleanup: report.cleanup, sharedMigrationExecuted: false }));
  }
}
if (process.argv.includes("--initialize-protected-backup")) initialize();
else {
  const id = process.argv.find(a => a.startsWith("--backup-id="))?.slice("--backup-id=".length);
  rehearse(id).catch(e => { console.error("Protected archive verification failed:", e.name); process.exitCode = 1; });
}
