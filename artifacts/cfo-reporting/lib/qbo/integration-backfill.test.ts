import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { pool } from "@workspace/db";
import { decryptToken, encryptToken } from "./encryption";

// Development-only migration preservation check. Requires the additive
// nullable integration_id stage; all synthetic writes are rolled back.
async function run() {
  if (process.env.NODE_ENV === "production") throw new Error("Development migration test must not run in production.");
  process.env.QBO_TOKEN_ENCRYPTION_KEY = randomBytes(32).toString("hex");
  const client = await pool.connect();
  const companyId = randomUUID();
  try {
    await client.query("BEGIN");
    const orgId = randomUUID();
    await client.query("INSERT INTO organizations (id, name) VALUES ($1, $2)", [orgId, "Synthetic migration firm"]);
    await client.query("INSERT INTO companies (id, organization_id, name) VALUES ($1, $2, $3)", [companyId, orgId, "Synthetic migration company"]);
    await client.query(`INSERT INTO qbo_connections
      (company_id, realm_id, encrypted_access_token, encrypted_refresh_token, access_token_expires_at, refresh_token_expires_at)
      VALUES ($1, $2, $3, $4, now() + interval '1 hour', now() + interval '1 day')`, [
      companyId, String(BigInt(`0x${randomBytes(8).toString("hex")}`)),
      encryptToken("synthetic-legacy-access", companyId), encryptToken("synthetic-legacy-refresh", companyId),
    ]);
    const before = (await client.query("SELECT * FROM qbo_connections WHERE company_id = $1", [companyId])).rows[0];
    const backfill = await readFile("lib/db/development/backfill-qbo-integrations.sql", "utf8");
    await client.query(backfill);
    const after = (await client.query("SELECT * FROM qbo_connections WHERE company_id = $1", [companyId])).rows[0];
    assert.ok(after.integration_id);
    assert.deepEqual({ ...after, integration_id: null }, before, "Backfill must change only the integration identity, never tokens, realm or dates.");
    assert.equal(decryptToken(after.encrypted_refresh_token, companyId), "synthetic-legacy-refresh");
    const integration = (await client.query("SELECT company_id, provider FROM integrations WHERE id = $1", [after.integration_id])).rows[0];
    assert.equal(integration.company_id, companyId);
    assert.equal(integration.provider, "QUICKBOOKS_ONLINE");
    const countBefore = (await client.query("SELECT count(*) AS n FROM integrations")).rows[0].n;
    await client.query(backfill);
    assert.equal((await client.query("SELECT count(*) AS n FROM integrations")).rows[0].n, countBefore, "Re-running the backfill must not duplicate integrations.");
    console.info("PASS: legacy QBO metadata backfill preserves ciphertext, company-bound decryption, realm/status/dates and is idempotent.");
  } finally {
    await client.query("ROLLBACK");
    client.release();
    await pool.end();
  }
}
run().catch((error) => { console.error(error); process.exitCode = 1; });