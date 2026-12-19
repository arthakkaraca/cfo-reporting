# Protected development backup and restricted-role rehearsal

## Final result

**PASS — 12 isolated verification groups, plus a passing fresh read-only shared
source comparison. No unresolved permission failures.**

The actual shared development application schema/data was exported through the
explicit development database interface in one REPEATABLE READ READ ONLY
transaction. It was encrypted before writing backup bytes to disk, restored into
a separate disposable PostgreSQL 16.10 instance, and migrated there with a
restricted migration role.

The exact candidate checksum was verified before isolated execution:

```text
1a070cb0f7b16724fc44deb43574aafcbf754b0a40ce7c9344fcce2647430152
```

Candidate:
`lib/db/migrations/prepared/financial-phase2a-worker-safety-001/migration.sql`

Both original reviewed proposals and the executable candidate are unchanged.
No shared migration, shared role change, production access, schema push, live QBO
call, worker/schedule activation or deployment was performed.

## Preserved protected backup

Directory, relative to the workspace:

```text
.protected-backups/2026-10-31T01-55-09-674Z-1c91ce51-1011-43bf-9db7-fa8329ca501e/
```

Snapshot timestamp: **2026-10-31 01:55:47.680565 UTC**

Encrypted archive: `database.logical.aes256gcm`

Size: **68,651 bytes**

Ciphertext SHA-256:

```text
812a6871c37fc861dbd8244d0fadd36b865dba5d7065ac6929faaea14669de4e
```

Companion files:

- `encryption-envelope.json`: algorithm, nonce, authentication tag, wrapped
  data key and ciphertext checksum.
- `recipient.private.encrypted.pem`: passphrase-encrypted private unwrap key.
- `recipient.public.pem`: corresponding public key.
- `backup-manifest.json`: source scope, timestamp, checksum, counts and verified
  restoration/rehearsal status.
- `verification.json`: restore/migration/cleanup result.

Protection:

- AES-256-GCM authenticated archive encryption with a random data key.
- RSA-3072 OAEP-SHA256 wraps that data key.
- The private unwrap key is stored only as encrypted PKCS8 using the existing
  **workspace SESSION_SECRET** as its passphrase. No secret value was displayed,
  persisted in the manifest, rotated or changed.
- The archive was fully authenticated before any restored SQL was executed.
- Backup directories are mode `0700`; archive, envelope and key files are
  `0400`; status/manifest files are `0600`.
- `.protected-backups/` is excluded from both Git and deployment files.
- No plaintext backup file, source rows or credentials were placed in reports,
  Git, deployment bundles or the Library.
- The backup remains in the workspace; it was not deleted during cleanup.

**Recovery dependency:** retain the encrypted archive, envelope and encrypted
private key together, plus access to the SESSION_SECRET value that existed at
backup creation. A later secret rotation requires retaining the old value through
an approved secrets process. The files alone are intentionally insufficient.

This is a retained workspace backup, **not an independently stored/off-workspace
disaster-recovery copy**. It is excluded from Git/checkpoint code history and
must not be assumed to survive loss of the entire workspace.

## Backup scope and target safety

The shell environment reported a production runtime marker. The initial shell
export guard stopped before opening a database connection. It was not bypassed.
Instead, source access used `executeSql` with **environment=development** and a
database fingerprint check. The final restore harness contains no source
DATABASE_URL connection path.

The archive is an application logical-SQL backup format, **not a pg_dump custom
archive**. The exporter captured the actual source schema/data in a single
consistent read-only snapshot, retaining:

- All 18 public application tables and their rows.
- Column types, nullability and default expressions.
- Six enum types and their label order.
- Primary keys, UNIQUE and CHECK constraints.
- All standalone indexes and foreign keys.
- Source table ownership/ACL metadata for reference.
- Source-side exact data fingerprints and logical catalog state.

Unsupported-object checks returned zero for user functions/triggers, event
triggers, extra extensions, non-public user schemas, and special relation kinds.
Identity/generated columns and unvalidated constraints were also rejected by
the source-shape guard. The observed source required only the built-in PL/pgSQL
environment. This format must not silently omit newly introduced unsupported
objects in a future backup.

The archive is scoped to the database's public application schema/data, not
cluster globals, PostgreSQL system catalogs, role passwords or workspace secrets.
Source table ownership/ACL metadata was retained but deliberately not replayed:
restored legacy objects belong to a separate local restore owner so migration
permissions can be tested independently.

Financial/JSON/numeric values remained SQL literal text produced by PostgreSQL.
Actual row values were never parsed into JavaScript numbers. Restoration matched
source row fingerprints computed inside PostgreSQL.

Four source query groups were used: target guard, protected export, final
source comparison, and supplemental export-scope metadata validation. All used
explicit READ ONLY transactions. No source DDL, DML or role statement was submitted.
The supplemental check found zero policies, RLS tables, large objects, public
domains, publications, subscriptions or default-ACL records requiring additional
export handling.

## Existing data preservation

At the snapshot:

| Existing records | Count | Result |
|---|---:|---|
| Companies | 3 | Restored exactly; unchanged after isolated migration |
| Organizations | 1 | Restored exactly; unchanged after isolated migration |
| Users | 1 | Fingerprint preserved |
| Firm memberships | 1 | Fingerprint preserved |
| Integrations / QBO connections | 0 / 0 | Schema restored; no connections introduced |
| Accounts / mappings / legacy snapshots | 0 | Schema restored; no populated-history claim |

All 18 restored tables matched source data fingerprints and logical column,
constraint and index definitions. Source and restored clusters have different
OIDs, as expected; cross-cluster comparison used logical definitions.

Within the restored instance, the before/after migration comparison additionally
verified that **existing constraint/index OIDs and all legacy rows/definitions
remained unchanged**.

A fresh, separate READ ONLY comparison after cleanup confirmed the actual shared
source's rows and catalog remained unchanged and its Phase 2 job table was still
absent. This is not merely a successful dump command or a synthetic fixture test.

## Intended restricted migration role

Role name in the disposable instance: `financial_migrator`.

Attributes:

```text
LOGIN
NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT
NOREPLICATION NOBYPASSRLS
```

The role was not a member of the restore-owner role and had no database CREATE
privilege or legacy-company-table SELECT/INSERT/UPDATE/DELETE/TRUNCATE rights.
It did not own the restored legacy tables. No source ownership or shared role
was changed.

Successful intended grants, **all confined to the disposable instance**:

```sql
GRANT USAGE, CREATE ON SCHEMA public TO financial_migrator;
GRANT USAGE ON LANGUAGE plpgsql TO financial_migrator;
GRANT USAGE ON TYPE public.integration_provider,
                    public.statement_report_type TO financial_migrator;
GRANT REFERENCES (id) ON public.users TO financial_migrator;
GRANT REFERENCES (id, organization_id) ON public.companies TO financial_migrator;
GRANT REFERENCES (id, company_id, provider)
  ON public.integrations TO financial_migrator;
GRANT REFERENCES (id, company_id) ON public.sync_runs TO financial_migrator;
```

The local harness revoked inherited PUBLIC schema/language/type access before
granting the intended permissions, so those grants were not silently supplied by
PUBLIC defaults. No broad SELECT/DML/owner grant was needed to install the candidate.

These are a verified **migration-role** permission set, not runtime worker
permissions. The role owns the newly created financial objects and can therefore
alter its own objects; it is not an independent tamper-proof audit role.

### Permission failures — expected negative tests

| Removed permission | SQLSTATE | PostgreSQL error |
|---|---|---|
| Initial schema privileges absent | `42501` | `permission denied for schema public` |
| Users REFERENCES | `42501` | `permission denied for table users` |
| Companies REFERENCES | `42501` | `permission denied for table companies` |
| Integrations REFERENCES | `42501` | `permission denied for table integrations` |
| Sync runs REFERENCES | `42501` | `permission denied for table sync_runs` |

Every failure rolled back. Each test verified unchanged legacy state and no
partially installed job table. After restoring the intended local grants,
the complete exact candidate committed successfully. **There were no unexpected
permission failures with the intended grant set.**

## Verification groups

1. Protected archive checksum and complete authentication before restore.
2. Actual development logical backup restores to private PostgreSQL.
3. All 18 restored tables match source fingerprints and logical schema.
4. No-grant restricted role fails safely.
5. Missing users REFERENCES fails safely.
6. Missing companies REFERENCES fails safely.
7. Missing integrations REFERENCES fails safely.
8. Missing sync_runs REFERENCES fails safely.
9. Role has no elevated/inherited owner/database CREATE/legacy company DML access.
10. Exact combined candidate commits with intended restricted permissions.
11. Company/organization records and all legacy row/key/index identities preserved.
12. All expected new financial objects installed without inserting rows.

Installed in the disposable instance: **4 tables, 2 domains, 7 functions and
8 enabled user triggers**, with zero jobs/schedules/statements/lines.

The restored-data rehearsal did not run provider calls or financial workers.
Earlier 29 worker-behavior and 37-prefix rollback tests remain separate evidence;
they were not unnecessarily repeated against copied private user data.

## Cleanup, audit and remaining boundaries

- Private PostgreSQL was stopped and its data directory, local roles and private
  server log were removed.
- The encrypted backup and recovery companions remain preserved.
- Durable version/checksum-linked STARTED and VERIFIED_ISOLATED audit events were
  added under the prepared migration package, identifying the backup and role.
- Shared-development migration status remains **NOT_EXECUTED**.
- Application code, approved SQL, QBO connections and credentials remain unchanged.

Remaining limits: no populated financial history existed in this source;
backup decryption depends on retained secret material; no off-workspace backup
copy exists; restored ownership/grants intentionally differ; a real shared
migration may encounter new concurrent locking or drift.

Any shared role/grant changes, shared migration execution, additional data export,
shared restore/repair, worker activation, live QBO operation, production access
or deployment still requires separate explicit approval.

Evidence:

- `lib/db/development/protected-restore-rehearsal.cjs` — private restore/role harness.
- `generated-artifacts/protected-restore-rehearsal/<backup-id>/results.json`
- `generated-artifacts/protected-restore-rehearsal/<backup-id>/final-source-check.json`
- Protected backup's `backup-manifest.json` and `verification.json`.

**Stopped after verification for review.**
