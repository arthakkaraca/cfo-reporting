import "server-only";
import { pool } from "@workspace/db";
import type { Account, BankItem, HistoryModel, Rule, Suggestion } from "./bank";
import { defaultConfig, type ClientConfig, type Profile, type RecognitionRow } from "./sources";
import { DEFAULT_CATEGORIES, DEFAULT_FIRM_RULES, type Accuracy, type Category, type FirmRule, type MapEntry } from "./categories";
export type Catalog = { accounts: Account[]; classes: { id: string; name: string }[]; vendors: { id: string; name: string }[]; customers: { id: string; name: string }[] };

// Additive bookkeeping tables, created on first use like the other feature tables.
export const BOOKS_SCHEMA = `
CREATE TABLE IF NOT EXISTS books_settings (
  company_id uuid PRIMARY KEY REFERENCES companies(id),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  uncategorized_ids jsonb,
  clearing_account_id text,
  lookback_days int NOT NULL DEFAULT 90,
  ai_enabled boolean NOT NULL DEFAULT true,
  history jsonb,
  history_at timestamptz,
  catalog jsonb,
  scanned_at timestamptz,
  scan_started_at timestamptz,
  scan_error text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS books_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  company_id uuid NOT NULL REFERENCES companies(id),
  item_key text NOT NULL,
  item jsonb NOT NULL,
  suggestion jsonb,
  status text NOT NULL DEFAULT 'open',
  status_note text,
  seen_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, item_key)
);
CREATE INDEX IF NOT EXISTS books_items_open ON books_items (company_id, status);
CREATE TABLE IF NOT EXISTS books_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  company_id uuid NOT NULL REFERENCES companies(id),
  item_id uuid REFERENCES books_items(id) ON DELETE SET NULL,
  kind text NOT NULL,
  plan jsonb NOT NULL,
  state jsonb NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'running',
  summary text NOT NULL DEFAULT '',
  error text,
  approved_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  undone_by text,
  undone_at timestamptz
);
CREATE INDEX IF NOT EXISTS books_actions_company ON books_actions (company_id, created_at DESC);
CREATE TABLE IF NOT EXISTS books_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  company_id uuid NOT NULL REFERENCES companies(id),
  contains text NOT NULL,
  direction text,
  bank_account_id text,
  account_id text NOT NULL,
  class_id text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE books_settings ADD COLUMN IF NOT EXISTS setup_completed_at timestamptz;
ALTER TABLE books_settings ADD COLUMN IF NOT EXISTS accuracy jsonb;
ALTER TABLE books_settings ADD COLUMN IF NOT EXISTS config jsonb;
ALTER TABLE books_settings ADD COLUMN IF NOT EXISTS profile jsonb;
ALTER TABLE books_settings ADD COLUMN IF NOT EXISTS recognition jsonb;
CREATE TABLE IF NOT EXISTS books_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  key text NOT NULL,
  name text NOT NULL,
  kind text NOT NULL,
  direction text NOT NULL,
  line text NOT NULL,
  synonyms jsonb NOT NULL DEFAULT '[]',
  position int NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true,
  UNIQUE (organization_id, key)
);
CREATE TABLE IF NOT EXISTS books_firm_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  contains text NOT NULL,
  direction text,
  category_id uuid NOT NULL REFERENCES books_categories(id) ON DELETE CASCADE,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS books_firm_rules_unique ON books_firm_rules (organization_id, lower(contains), coalesce(direction, ''));
CREATE TABLE IF NOT EXISTS books_category_map (
  company_id uuid NOT NULL REFERENCES companies(id),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  category_id uuid NOT NULL REFERENCES books_categories(id) ON DELETE CASCADE,
  account_id text,
  source text NOT NULL,
  confirmed boolean NOT NULL DEFAULT false,
  confidence real NOT NULL DEFAULT 0,
  reason text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, category_id)
);
`;
let ready: Promise<void> | null = null;
export function ensureBooksSchema(): Promise<void> {
  ready ??= (async () => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext('books-schema'))");
      await client.query(BOOKS_SCHEMA);
      await client.query("COMMIT");
    } catch (e) { await client.query("ROLLBACK").catch(() => {}); ready = null; throw e; }
    finally { client.release(); }
  })();
  return ready;
}

export type Settings = { uncategorizedIds: string[] | null; clearingAccountId: string | null; lookbackDays: number; aiEnabled: boolean;
  history: HistoryModel | null; historyAt: string | null; catalog: Catalog | null; setupCompletedAt: string | null; accuracy: Accuracy | null; config: ClientConfig; profile: Profile | null; recognition: { checkedAt: string; rows: RecognitionRow[] } | null; scannedAt: string | null; scanStartedAt: string | null; scanError: string | null };
const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;
export async function getSettings(org: string, company: string): Promise<Settings> {
  await ensureBooksSchema();
  const { rows } = await pool.query("SELECT * FROM books_settings WHERE organization_id = $1 AND company_id = $2", [org, company]);
  const r = rows[0];
  return { uncategorizedIds: r?.uncategorized_ids ?? null, clearingAccountId: r?.clearing_account_id ?? null, lookbackDays: r?.lookback_days ?? 90, aiEnabled: r?.ai_enabled ?? true,
    history: r?.history ?? null, historyAt: iso(r?.history_at), catalog: r?.catalog ?? null, setupCompletedAt: iso(r?.setup_completed_at), accuracy: r?.accuracy ?? null, config: { ...defaultConfig(), ...(r?.config ?? {}) }, profile: r?.profile ?? null, recognition: r?.recognition ?? null, scannedAt: iso(r?.scanned_at), scanStartedAt: iso(r?.scan_started_at), scanError: r?.scan_error ?? null };
}
export async function saveSettings(org: string, company: string, s: Partial<Pick<Settings, "uncategorizedIds" | "clearingAccountId" | "lookbackDays" | "aiEnabled">>) {
  await ensureBooksSchema();
  await pool.query(`INSERT INTO books_settings (company_id, organization_id, uncategorized_ids, clearing_account_id, lookback_days, ai_enabled)
    VALUES ($2, $1, $3, $4, COALESCE($5, 90), COALESCE($6, true))
    ON CONFLICT (company_id) DO UPDATE SET
      uncategorized_ids = CASE WHEN $7 THEN EXCLUDED.uncategorized_ids ELSE books_settings.uncategorized_ids END,
      clearing_account_id = CASE WHEN $8 THEN EXCLUDED.clearing_account_id ELSE books_settings.clearing_account_id END,
      lookback_days = COALESCE($5, books_settings.lookback_days), ai_enabled = COALESCE($6, books_settings.ai_enabled), updated_at = now()
    WHERE books_settings.organization_id = $1`,
    [org, company, s.uncategorizedIds === undefined ? null : JSON.stringify(s.uncategorizedIds), s.clearingAccountId ?? null, s.lookbackDays ?? null, s.aiEnabled ?? null,
      s.uncategorizedIds !== undefined, s.clearingAccountId !== undefined]);
}
/** Claims the scan slot for a company (a stuck claim expires after 10 minutes). */
export async function claimScan(org: string, company: string): Promise<boolean> {
  await ensureBooksSchema();
  const { rowCount } = await pool.query(`INSERT INTO books_settings (company_id, organization_id, scan_started_at) VALUES ($2, $1, now())
    ON CONFLICT (company_id) DO UPDATE SET scan_started_at = now()
    WHERE books_settings.organization_id = $1 AND (books_settings.scan_started_at IS NULL OR books_settings.scan_started_at < now() - interval '10 minutes')`, [org, company]);
  return (rowCount ?? 0) > 0;
}
export async function finishScan(org: string, company: string, r: { error: string | null; history?: HistoryModel; catalog?: Catalog }) {
  await pool.query(`UPDATE books_settings SET scan_started_at = NULL, scan_error = $3, scanned_at = CASE WHEN $3::text IS NULL THEN now() ELSE scanned_at END,
    history = COALESCE($4::jsonb, history), history_at = CASE WHEN $4::jsonb IS NULL THEN history_at ELSE now() END, catalog = COALESCE($5::jsonb, catalog)
    WHERE organization_id = $1 AND company_id = $2`, [org, company, r.error, r.history ? JSON.stringify(r.history) : null, r.catalog ? JSON.stringify(r.catalog) : null]);
}
export async function addCatalogAccount(org: string, company: string, a: Account) {
  await pool.query(`UPDATE books_settings SET catalog = jsonb_set(catalog, '{accounts}', (catalog->'accounts') || $3::jsonb) WHERE organization_id = $1 AND company_id = $2 AND catalog IS NOT NULL`,
    [org, company, JSON.stringify([a])]);
}

export type ItemRow = { id: string; item: BankItem; suggestion: Suggestion | null; status: "open" | "posted" | "dismissed" | "resolved" | "failed"; statusNote: string | null; updatedAt: string };
const toItem = (r: Record<string, unknown>): ItemRow => ({ id: r.id as string, item: r.item as BankItem, suggestion: (r.suggestion ?? null) as Suggestion | null,
  status: r.status as ItemRow["status"], statusNote: (r.status_note ?? null) as string | null, updatedAt: (r.updated_at as Date).toISOString() });
/**
 * Saves what the scan found: new items are added, open items are refreshed (keeping a suggestion unless a new one is given),
 * and open items no longer uncategorized in QuickBooks are marked as resolved elsewhere.
 */
export async function upsertItems(org: string, company: string, found: { item: BankItem; suggestion: Suggestion | null }[]) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const f of found) {
      await client.query(`INSERT INTO books_items (organization_id, company_id, item_key, item, suggestion) VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (company_id, item_key) DO UPDATE SET item = EXCLUDED.item, seen_at = now(), updated_at = now(),
          suggestion = COALESCE(EXCLUDED.suggestion, books_items.suggestion),
          status = CASE WHEN books_items.status IN ('resolved', 'failed') THEN 'open' ELSE books_items.status END
        WHERE books_items.organization_id = $1 AND books_items.status IN ('open', 'resolved', 'failed')`,
        [org, company, f.item.key, JSON.stringify(f.item), f.suggestion ? JSON.stringify(f.suggestion) : null]);
    }
    const keys = found.map(f => f.item.key);
    await client.query(`UPDATE books_items SET status = 'resolved', status_note = 'Categorized outside this app', updated_at = now()
      WHERE organization_id = $1 AND company_id = $2 AND status = 'open' AND NOT (item_key = ANY($3::text[]))`, [org, company, keys]);
    await client.query("COMMIT");
  } catch (e) { await client.query("ROLLBACK").catch(() => {}); throw e; }
  finally { client.release(); }
}
export async function listItems(org: string, company: string, statuses: string[], limit = 2000): Promise<ItemRow[]> {
  await ensureBooksSchema();
  const { rows } = await pool.query(`SELECT * FROM books_items WHERE organization_id = $1 AND company_id = $2 AND status = ANY($3::text[])
    ORDER BY (item->>'date') DESC, item_key LIMIT $4`, [org, company, statuses, limit]);
  return rows.map(toItem);
}
export async function getItems(org: string, company: string, ids: string[]): Promise<ItemRow[]> {
  const { rows } = await pool.query("SELECT * FROM books_items WHERE organization_id = $1 AND company_id = $2 AND id = ANY($3::uuid[])", [org, company, ids]);
  return rows.map(toItem);
}
export async function setItemStatus(org: string, company: string, ids: string[], status: ItemRow["status"], note: string | null, onlyFrom: ItemRow["status"][] = ["open", "failed"]) {
  const { rowCount } = await pool.query(`UPDATE books_items SET status = $4, status_note = $5, updated_at = now()
    WHERE organization_id = $1 AND company_id = $2 AND id = ANY($3::uuid[]) AND status = ANY($6::text[])`, [org, company, ids, status, note, onlyFrom]);
  return rowCount ?? 0;
}
/** Takes an item out of the queue for execution; false if someone else already did. */
export async function claimItem(org: string, company: string, id: string): Promise<boolean> {
  const { rowCount } = await pool.query(`UPDATE books_items SET status = 'posted', status_note = 'Posting…', updated_at = now()
    WHERE organization_id = $1 AND company_id = $2 AND id = $3 AND status IN ('open', 'failed')`, [org, company, id]);
  return (rowCount ?? 0) > 0;
}

export type ActionRow = { id: string; itemId: string | null; kind: string; plan: Record<string, unknown>; state: Record<string, unknown>; status: "running" | "done" | "failed" | "undone";
  summary: string; error: string | null; approvedBy: string; createdAt: string; finishedAt: string | null; undoneBy: string | null; undoneAt: string | null };
const toAction = (r: Record<string, unknown>): ActionRow => ({ id: r.id as string, itemId: (r.item_id ?? null) as string | null, kind: r.kind as string, plan: r.plan as Record<string, unknown>,
  state: r.state as Record<string, unknown>, status: r.status as ActionRow["status"], summary: r.summary as string, error: (r.error ?? null) as string | null, approvedBy: r.approved_by as string,
  createdAt: (r.created_at as Date).toISOString(), finishedAt: iso(r.finished_at as Date | null), undoneBy: (r.undone_by ?? null) as string | null, undoneAt: iso(r.undone_at as Date | null) });
export async function createAction(org: string, company: string, a: { itemId: string | null; kind: string; plan: unknown; summary: string; approvedBy: string }): Promise<string> {
  const { rows } = await pool.query(`INSERT INTO books_actions (organization_id, company_id, item_id, kind, plan, summary, approved_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [org, company, a.itemId, a.kind, JSON.stringify(a.plan), a.summary, a.approvedBy]);
  return rows[0].id as string;
}
/** Records progress after each step so a failure can be retried or undone precisely. */
export async function saveActionState(org: string, id: string, state: Record<string, unknown>) {
  await pool.query("UPDATE books_actions SET state = $3 WHERE organization_id = $1 AND id = $2", [org, id, JSON.stringify(state)]);
}
export async function finishAction(org: string, id: string, status: "done" | "failed", error: string | null) {
  await pool.query("UPDATE books_actions SET status = $3, error = $4, finished_at = now() WHERE organization_id = $1 AND id = $2", [org, id, status, error]);
}
export async function markUndone(org: string, id: string, by: string): Promise<boolean> {
  const { rowCount } = await pool.query("UPDATE books_actions SET status = 'undone', undone_by = $3, undone_at = now() WHERE organization_id = $1 AND id = $2 AND status = 'done'", [org, id, by]);
  return (rowCount ?? 0) > 0;
}
export async function listActions(org: string, company: string, limit = 200): Promise<ActionRow[]> {
  await ensureBooksSchema();
  const { rows } = await pool.query("SELECT * FROM books_actions WHERE organization_id = $1 AND company_id = $2 ORDER BY created_at DESC LIMIT $3", [org, company, limit]);
  return rows.map(toAction);
}
export async function getAction(org: string, company: string, id: string): Promise<ActionRow | null> {
  const { rows } = await pool.query("SELECT * FROM books_actions WHERE organization_id = $1 AND company_id = $2 AND id = $3", [org, company, id]);
  return rows[0] ? toAction(rows[0]) : null;
}

export async function listRules(org: string, company: string): Promise<(Rule & { createdBy: string; createdAt: string })[]> {
  await ensureBooksSchema();
  const { rows } = await pool.query("SELECT * FROM books_rules WHERE organization_id = $1 AND company_id = $2 ORDER BY created_at", [org, company]);
  return rows.map(r => ({ id: r.id, contains: r.contains, direction: r.direction, bankAccountId: r.bank_account_id, accountId: r.account_id, classId: r.class_id, createdBy: r.created_by, createdAt: r.created_at.toISOString() }));
}
export async function addRule(org: string, company: string, r: Omit<Rule, "id">, by: string) {
  await pool.query(`INSERT INTO books_rules (organization_id, company_id, contains, direction, bank_account_id, account_id, class_id, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [org, company, r.contains, r.direction, r.bankAccountId, r.accountId, r.classId, by]);
}
export async function deleteRule(org: string, company: string, id: string) {
  await pool.query("DELETE FROM books_rules WHERE organization_id = $1 AND company_id = $2 AND id = $3", [org, company, id]);
}

// ---- firm categories, firm rules, client mapping ----
/** Seeds the draft category list and starter vendor rules the first time a firm uses Bookkeeping (never again after that). */
export async function ensureFirmLibrary(org: string, by: string) {
  await ensureBooksSchema();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('books-library:' || $1))", [org]);
    const { rows } = await client.query("SELECT count(*)::int AS n FROM books_categories WHERE organization_id = $1", [org]);
    if (rows[0].n === 0) {
      for (const [i, [key, name, kind, direction, line, synonyms]] of DEFAULT_CATEGORIES.entries())
        await client.query("INSERT INTO books_categories (organization_id, key, name, kind, direction, line, synonyms, position) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [org, key, name, kind, direction, line, JSON.stringify(synonyms), i * 10]);
      for (const [contains, direction, key] of DEFAULT_FIRM_RULES)
        await client.query(`INSERT INTO books_firm_rules (organization_id, contains, direction, category_id, created_by)
          SELECT $1, $2, $3, id, $5 FROM books_categories WHERE organization_id = $1 AND key = $4 ON CONFLICT DO NOTHING`, [org, contains, direction, key, by]);
    }
    await client.query("COMMIT");
  } catch (e) { await client.query("ROLLBACK").catch(() => {}); throw e; }
  finally { client.release(); }
}
export async function listCategories(org: string): Promise<Category[]> {
  const { rows } = await pool.query("SELECT * FROM books_categories WHERE organization_id = $1 ORDER BY position, name", [org]);
  return rows.map(r => ({ id: r.id, key: r.key, name: r.name, kind: r.kind, direction: r.direction, line: r.line, synonyms: r.synonyms ?? [], position: r.position, active: r.active }));
}
export async function saveCategory(org: string, c: { id?: string; name: string; kind: string; direction: string; line: string; synonyms: string[]; active: boolean }) {
  if (c.id) {
    await pool.query("UPDATE books_categories SET name = $3, kind = $4, direction = $5, line = $6, synonyms = $7, active = $8 WHERE organization_id = $1 AND id = $2",
      [org, c.id, c.name, c.kind, c.direction, c.line, JSON.stringify(c.synonyms), c.active]);
  } else {
    const key = `custom_${Date.now().toString(36)}`;
    await pool.query(`INSERT INTO books_categories (organization_id, key, name, kind, direction, line, synonyms, position)
      VALUES ($1,$2,$3,$4,$5,$6,$7, COALESCE((SELECT max(position) + 10 FROM books_categories WHERE organization_id = $1), 0))`, [org, key, c.name, c.kind, c.direction, c.line, JSON.stringify(c.synonyms)]);
  }
}
export async function listFirmRules(org: string): Promise<(FirmRule & { createdAt: string })[]> {
  const { rows } = await pool.query("SELECT * FROM books_firm_rules WHERE organization_id = $1 ORDER BY lower(contains)", [org]);
  return rows.map(r => ({ id: r.id, contains: r.contains, direction: r.direction, categoryId: r.category_id, createdAt: r.created_at.toISOString() }));
}
export async function addFirmRule(org: string, r: { contains: string; direction: string | null; categoryId: string }, by: string): Promise<boolean> {
  const { rowCount } = await pool.query(`INSERT INTO books_firm_rules (organization_id, contains, direction, category_id, created_by)
    SELECT $1, $2, $3, id, $5 FROM books_categories WHERE organization_id = $1 AND id = $4 ON CONFLICT DO NOTHING`, [org, r.contains, r.direction, r.categoryId, by]);
  return (rowCount ?? 0) > 0;
}
export async function deleteFirmRule(org: string, id: string) { await pool.query("DELETE FROM books_firm_rules WHERE organization_id = $1 AND id = $2", [org, id]); }
export async function getMapping(org: string, company: string): Promise<Map<string, MapEntry>> {
  const { rows } = await pool.query("SELECT * FROM books_category_map WHERE organization_id = $1 AND company_id = $2", [org, company]);
  return new Map(rows.map(r => [r.category_id as string, { categoryId: r.category_id, accountId: r.account_id, source: r.source, confirmed: r.confirmed, confidence: r.confidence, reason: r.reason } as MapEntry]));
}
/** Saves mapping entries. Suggestions never overwrite an entry a person confirmed. */
export async function saveMapping(org: string, company: string, entries: MapEntry[], fromSuggestion: boolean) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const e of entries) {
      await client.query(`INSERT INTO books_category_map (company_id, organization_id, category_id, account_id, source, confirmed, confidence, reason)
        SELECT $2, $1, id, $4, $5, $6, $7, $8 FROM books_categories WHERE organization_id = $1 AND id = $3
        ON CONFLICT (company_id, category_id) DO UPDATE SET account_id = EXCLUDED.account_id, source = EXCLUDED.source, confirmed = EXCLUDED.confirmed,
          confidence = EXCLUDED.confidence, reason = EXCLUDED.reason, updated_at = now()
        WHERE books_category_map.organization_id = $1 AND (NOT $9 OR NOT books_category_map.confirmed)`,
        [org, company, e.categoryId, e.accountId, e.source, e.confirmed, e.confidence, e.reason, fromSuggestion]);
    }
    await client.query("COMMIT");
  } catch (e) { await client.query("ROLLBACK").catch(() => {}); throw e; }
  finally { client.release(); }
}
export async function saveSetupState(org: string, company: string, s: { accuracy?: Accuracy; completed?: boolean }) {
  await ensureBooksSchema();
  await pool.query(`INSERT INTO books_settings (company_id, organization_id, accuracy, setup_completed_at) VALUES ($2, $1, $3, CASE WHEN $4 THEN now() END)
    ON CONFLICT (company_id) DO UPDATE SET accuracy = COALESCE($3, books_settings.accuracy),
      setup_completed_at = CASE WHEN $4 IS NULL THEN books_settings.setup_completed_at WHEN $4 THEN now() ELSE NULL END
    WHERE books_settings.organization_id = $1`, [org, company, s.accuracy ? JSON.stringify(s.accuracy) : null, s.completed ?? null]);
}

export async function saveClientConfig(org: string, company: string, c: { config?: ClientConfig; profile?: Profile; recognition?: { checkedAt: string; rows: RecognitionRow[] } }) {
  await ensureBooksSchema();
  await pool.query(`INSERT INTO books_settings (company_id, organization_id, config, profile, recognition) VALUES ($2, $1, $3, $4, $5)
    ON CONFLICT (company_id) DO UPDATE SET config = COALESCE($3, books_settings.config), profile = COALESCE($4, books_settings.profile),
      recognition = COALESCE($5, books_settings.recognition), updated_at = now()
    WHERE books_settings.organization_id = $1`, [org, company, c.config ? JSON.stringify(c.config) : null, c.profile ? JSON.stringify(c.profile) : null, c.recognition ? JSON.stringify(c.recognition) : null]);
}
