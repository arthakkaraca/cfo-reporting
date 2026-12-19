-- Report packs (Google Sheets). Additive only; the app also creates these on first use.

CREATE TABLE IF NOT EXISTS report_google_connections (
  organization_id uuid PRIMARY KEY REFERENCES organizations(id),
  google_email text,
  encrypted_refresh_token text NOT NULL,
  root_folder_id text,
  connected_by_user_id uuid,
  connected_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS report_company_folders (
  company_id uuid PRIMARY KEY REFERENCES companies(id),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  folder_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS report_pack_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  company_id uuid NOT NULL REFERENCES companies(id),
  month text NOT NULL,
  basis text NOT NULL,
  status text NOT NULL CHECK (status IN ('running','succeeded','failed')),
  spreadsheet_id text,
  spreadsheet_url text,
  error text,
  created_by_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX IF NOT EXISTS report_pack_runs_company_idx ON report_pack_runs (company_id, created_at DESC);
