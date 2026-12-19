-- DEVELOPMENT ONLY. Run manually after the additive nullable-column schema
-- push and before making integration_id NOT NULL. Not a startup/deploy hook.
-- One atomic statement preserves every credential, realm, status and date.
WITH inserted AS (
  INSERT INTO integrations (company_id, provider, name, created_at, updated_at)
  SELECT company_id, 'QUICKBOOKS_ONLINE', 'QuickBooks Online', connected_at, updated_at
  FROM qbo_connections
  WHERE integration_id IS NULL
  RETURNING id, company_id
)
UPDATE qbo_connections AS qbo
SET integration_id = inserted.id
FROM inserted
WHERE qbo.company_id = inserted.company_id
  AND qbo.integration_id IS NULL;