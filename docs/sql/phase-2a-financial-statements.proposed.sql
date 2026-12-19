-- PHASE 2A SCHEMA PROPOSAL -- NOT APPROVED, NOT EXECUTED.
-- PostgreSQL 16; development review only. No production deployment script.
-- This file is deliberately outside every migration runner.
-- The exception below aborts the transaction even if a client continues after
-- errors. ROLLBACK is intentional. Removing the guard or changing the ending
-- requires a separately reviewed, explicitly approved execution artifact.
-- No existing table, key, enum, account, mapping, snapshot, or token is changed.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $proposal_only$
BEGIN
  RAISE EXCEPTION 'REVIEW ONLY: Phase 2A schema has not been approved for execution';
END;
$proposal_only$;

-- Deliberately no IF NOT EXISTS: a conflicting object must stop a future
-- approved migration, not silently accept an incompatible definition.
-- No extensions are required. sha256(bytea) and gen_random_uuid() are built in.
-- Existing types: public.integration_provider and public.statement_report_type.

-- Unconstrained numeric + CHECK avoids numeric(24,8)'s implicit input rounding.
-- Match current source parser bounds: < 10^16 absolute value, <= 8 decimals.
CREATE DOMAIN public.financial_source_amount AS numeric
  CHECK (VALUE > -10000000000000000
     AND VALUE < 10000000000000000
     AND VALUE = trunc(VALUE, 8));

-- Calculated controls can exceed a single source amount while diagnosing
-- a mismatch. Finite bounded numeric also rejects NaN and +/-Infinity.
CREATE DOMAIN public.financial_calculated_amount AS numeric
  CHECK (VALUE > -1000000000000000000000000
     AND VALUE < 1000000000000000000000000
     AND VALUE = trunc(VALUE, 8));

CREATE TABLE public.financial_sync_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  company_id uuid NOT NULL,
  integration_id uuid NOT NULL,
  provider public.integration_provider NOT NULL DEFAULT 'QUICKBOOKS_ONLINE',
  source_identity text NOT NULL CHECK (source_identity ~ '^[0-9a-f]{64}$'),
  statement_type public.statement_report_type NOT NULL,
  -- NULL means resolve QBO's preference at job execution, then pin that basis.
  requested_basis text CHECK (requested_basis IN ('Cash', 'Accrual')),
  authorized_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  enabled boolean NOT NULL DEFAULT false,
  -- Fixed UTC policy for this proposal; no client cron expressions.
  timezone text NOT NULL DEFAULT 'UTC' CHECK (timezone = 'UTC'),
  run_day smallint NOT NULL DEFAULT 2 CHECK (run_day BETWEEN 1 AND 28),
  run_hour_utc smallint NOT NULL DEFAULT 6 CHECK (run_hour_utc BETWEEN 0 AND 23),
  lookback_months smallint NOT NULL DEFAULT 1 CHECK (lookback_months BETWEEN 1 AND 24),
  next_run_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT fin_schedule_provider_ck CHECK (provider = 'QUICKBOOKS_ONLINE'),
  CONSTRAINT fin_schedule_enabled_ck CHECK (NOT enabled OR next_run_at IS NOT NULL),
  CONSTRAINT fin_schedule_company_org_fk FOREIGN KEY (company_id, organization_id)
    REFERENCES public.companies(id, organization_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fin_schedule_integration_fk FOREIGN KEY (integration_id, company_id, provider)
    REFERENCES public.integrations(id, company_id, provider) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fin_schedule_scope_uq UNIQUE
    (id, organization_id, company_id, integration_id, source_identity, statement_type, authorized_by_user_id)
);

CREATE UNIQUE INDEX fin_schedule_one_enabled_idx
  ON public.financial_sync_schedules(company_id, integration_id, statement_type)
  WHERE enabled;
CREATE INDEX fin_schedule_due_idx
  ON public.financial_sync_schedules(next_run_at, id) WHERE enabled;

CREATE TABLE public.financial_sync_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  company_id uuid NOT NULL,
  integration_id uuid NOT NULL,
  provider public.integration_provider NOT NULL DEFAULT 'QUICKBOOKS_ONLINE',
  source_identity text NOT NULL CHECK (source_identity ~ '^[0-9a-f]{64}$'),
  statement_type public.statement_report_type NOT NULL,
  reporting_month date NOT NULL CHECK
    (extract(day FROM reporting_month) = 1
     AND reporting_month >= DATE '1900-01-01' AND reporting_month < DATE '2200-01-01'),
  requested_basis text CHECK (requested_basis IN ('Cash', 'Accrual')),
  accounting_basis text CHECK (accounting_basis IN ('Cash', 'Accrual')),
  requested_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  trigger_kind text NOT NULL CHECK (trigger_kind IN ('MANUAL', 'BACKFILL', 'SCHEDULED')),
  schedule_id uuid,
  -- Identifies a scheduler cycle, independent of the backfilled target month.
  scheduled_for_month date CHECK
    (extract(day FROM scheduled_for_month) = 1
     AND scheduled_for_month >= DATE '1900-01-01' AND scheduled_for_month < DATE '2200-01-01'),
  -- Server-generated per resolved Company/month/statement request, not raw input.
  request_key text NOT NULL CHECK (request_key ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'QUEUED' CHECK (status IN
    ('QUEUED', 'RUNNING', 'RETRY_WAIT', 'RECONNECT_REQUIRED', 'SUCCEEDED', 'FAILED', 'CANCELLED')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts smallint NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 10),
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_id uuid,
  lease_generation bigint NOT NULL DEFAULT 0 CHECK (lease_generation >= 0),
  lease_expires_at timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  error_code text CHECK (length(error_code) <= 100),
  -- A closed-list safe summary only, never upstream bodies or credentials.
  error_message text CHECK (length(error_message) <= 500),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT fin_job_provider_ck CHECK (provider = 'QUICKBOOKS_ONLINE'),
  CONSTRAINT fin_job_attempts_ck CHECK (attempt_count <= max_attempts),
  CONSTRAINT fin_job_basis_ck CHECK
    (requested_basis IS NULL OR accounting_basis IS NULL OR requested_basis = accounting_basis),
  CONSTRAINT fin_job_schedule_ck CHECK
    ((trigger_kind = 'SCHEDULED' AND schedule_id IS NOT NULL AND scheduled_for_month IS NOT NULL)
     OR (trigger_kind <> 'SCHEDULED' AND schedule_id IS NULL AND scheduled_for_month IS NULL)),
  CONSTRAINT fin_job_lease_ck CHECK
    ((status = 'RUNNING' AND lease_id IS NOT NULL AND lease_expires_at IS NOT NULL
       AND accounting_basis IS NOT NULL AND started_at IS NOT NULL
       AND attempt_count > 0 AND lease_generation > 0)
     OR (status <> 'RUNNING' AND lease_id IS NULL AND lease_expires_at IS NULL)),
  CONSTRAINT fin_job_finished_ck CHECK
    ((status IN ('SUCCEEDED', 'FAILED', 'CANCELLED') AND finished_at IS NOT NULL)
     OR (status NOT IN ('SUCCEEDED', 'FAILED', 'CANCELLED') AND finished_at IS NULL)),
  CONSTRAINT fin_job_company_org_fk FOREIGN KEY (company_id, organization_id)
    REFERENCES public.companies(id, organization_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fin_job_integration_fk FOREIGN KEY (integration_id, company_id, provider)
    REFERENCES public.integrations(id, company_id, provider) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fin_job_schedule_fk FOREIGN KEY
    (schedule_id, organization_id, company_id, integration_id, source_identity, statement_type, requested_by_user_id)
    REFERENCES public.financial_sync_schedules
    (id, organization_id, company_id, integration_id, source_identity, statement_type, authorized_by_user_id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fin_job_request_uq UNIQUE (organization_id, requested_by_user_id, request_key),
  CONSTRAINT fin_job_snapshot_scope_uq UNIQUE
    (id, organization_id, company_id, integration_id, source_identity,
     statement_type, reporting_month, accounting_basis)
);

CREATE UNIQUE INDEX fin_job_one_running_company_idx
  ON public.financial_sync_jobs(company_id) WHERE status = 'RUNNING';
CREATE UNIQUE INDEX fin_job_schedule_cycle_idx
  ON public.financial_sync_jobs(schedule_id, scheduled_for_month, reporting_month)
  WHERE trigger_kind = 'SCHEDULED';
CREATE INDEX fin_job_claim_idx ON public.financial_sync_jobs(available_at, created_at, id)
  WHERE status IN ('QUEUED', 'RETRY_WAIT');
CREATE INDEX fin_job_expired_lease_idx ON public.financial_sync_jobs(lease_expires_at, id)
  WHERE status = 'RUNNING';
CREATE INDEX fin_job_batch_idx ON public.financial_sync_jobs(organization_id, batch_id, created_at, id);

CREATE TABLE public.financial_statement_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  company_id uuid NOT NULL,
  integration_id uuid NOT NULL,
  source_identity text NOT NULL CHECK (source_identity ~ '^[0-9a-f]{64}$'),
  job_id uuid NOT NULL,
  job_attempt integer NOT NULL CHECK (job_attempt > 0),
  lease_id uuid NOT NULL,
  lease_generation bigint NOT NULL CHECK (lease_generation > 0),
  sync_run_id uuid NOT NULL,
  statement_type public.statement_report_type NOT NULL,
  requested_month date NOT NULL,
  period_kind text NOT NULL CHECK (period_kind IN ('MONTHLY', 'FISCAL_YTD', 'AS_OF')),
  -- Actual source period month, not the refresh's comparison/anchor month.
  period_month date NOT NULL CHECK
    (extract(day FROM period_month) = 1
     AND period_month >= DATE '1899-01-01' AND period_month < DATE '2200-01-01'),
  period_start date,
  period_end date NOT NULL,
  accounting_basis text NOT NULL CHECK (accounting_basis IN ('Cash', 'Accrual')),
  -- Unknown header currency is permitted only for unusable UNSUPPORTED evidence.
  currency text CHECK (currency ~ '^[A-Z]{3}$'),
  source_environment text NOT NULL DEFAULT 'QBO_SANDBOX'
    CHECK (source_environment = 'QBO_SANDBOX'),
  provider_minor_version integer NOT NULL DEFAULT 75 CHECK (provider_minor_version > 0),
  fiscal_year_start_month smallint NOT NULL CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  source_generated_at timestamptz CHECK (source_generated_at IS NULL OR isfinite(source_generated_at)),
  captured_at timestamptz NOT NULL CHECK (isfinite(captured_at)),
  schema_version smallint NOT NULL DEFAULT 1 CHECK (schema_version = 1),
  parser_version text NOT NULL CHECK (length(parser_version) BETWEEN 1 AND 100),
  quality_status text NOT NULL CHECK
    (quality_status IN ('RECONCILED', 'NO_ACTIVITY', 'UNRECONCILED', 'UNSUPPORTED')),
  no_report_data boolean NOT NULL DEFAULT false,
  diagnostic_code text CHECK (length(diagnostic_code) <= 100),
  source_report jsonb NOT NULL CHECK
    (jsonb_typeof(source_report) = 'object' AND octet_length(source_report::text) <= 10000000),
  -- Assigned by the INSERT trigger; hash of canonical JSONB, not wire bytes.
  source_payload_sha256 text NOT NULL CHECK (source_payload_sha256 ~ '^[0-9a-f]{64}$'),
  expected_line_count integer NOT NULL CHECK (expected_line_count BETWEEN 0 AND 100100),
  ingest_xid xid8 NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT fin_snapshot_job_fk FOREIGN KEY
    (job_id, organization_id, company_id, integration_id, source_identity,
     statement_type, requested_month, accounting_basis)
    REFERENCES public.financial_sync_jobs
    (id, organization_id, company_id, integration_id, source_identity,
     statement_type, reporting_month, accounting_basis)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fin_snapshot_company_org_fk FOREIGN KEY (company_id, organization_id)
    REFERENCES public.companies(id, organization_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fin_snapshot_integration_fk FOREIGN KEY (integration_id, company_id)
    REFERENCES public.integrations(id, company_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fin_snapshot_run_fk FOREIGN KEY (sync_run_id, company_id)
    REFERENCES public.sync_runs(id, company_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fin_snapshot_month_ck CHECK
    (period_month <= requested_month
     AND period_end = (period_month + INTERVAL '1 month - 1 day')::date),
  CONSTRAINT fin_snapshot_period_ck CHECK
    ((statement_type = 'PROFIT_AND_LOSS' AND
       ((period_kind = 'MONTHLY' AND period_start IS NOT NULL AND period_start = period_month)
        OR (period_kind = 'FISCAL_YTD' AND period_start IS NOT NULL
          AND period_month = requested_month
          AND period_start = make_date(
            extract(year FROM period_month)::integer
              - CASE WHEN extract(month FROM period_month) < fiscal_year_start_month THEN 1 ELSE 0 END,
            fiscal_year_start_month, 1))))
     OR (statement_type = 'BALANCE_SHEET' AND period_kind = 'AS_OF'
         AND period_start IS NULL AND period_month = requested_month)),
  CONSTRAINT fin_snapshot_quality_ck CHECK
    ((quality_status = 'NO_ACTIVITY' AND no_report_data)
     OR (quality_status = 'RECONCILED' AND NOT no_report_data)
     OR quality_status IN ('UNRECONCILED', 'UNSUPPORTED')),
  CONSTRAINT fin_snapshot_source_time_ck CHECK
    (quality_status = 'UNSUPPORTED'
     OR (source_generated_at IS NOT NULL AND currency IS NOT NULL)),
  CONSTRAINT fin_snapshot_period_attempt_uq UNIQUE (job_id, job_attempt, period_kind, period_month),
  CONSTRAINT fin_snapshot_line_scope_uq UNIQUE
    (id, organization_id, company_id, integration_id, statement_type)
);

CREATE INDEX fin_snapshot_history_idx ON public.financial_statement_snapshots
  (organization_id, company_id, integration_id, source_identity,
   statement_type, period_kind, period_month, accounting_basis, currency, captured_at DESC, id DESC);
CREATE INDEX fin_snapshot_usable_idx ON public.financial_statement_snapshots
  (organization_id, company_id, integration_id, source_identity,
   statement_type, period_kind, period_month, accounting_basis, currency, captured_at DESC, id DESC)
  WHERE quality_status IN ('RECONCILED', 'NO_ACTIVITY');
CREATE INDEX fin_snapshot_run_idx ON public.financial_statement_snapshots(sync_run_id, company_id);

CREATE TABLE public.financial_statement_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  snapshot_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  company_id uuid NOT NULL,
  integration_id uuid NOT NULL,
  statement_type public.statement_report_type NOT NULL,
  line_key text NOT NULL CHECK (length(line_key) BETWEEN 1 AND 300),
  source_path text NOT NULL CHECK (length(source_path) BETWEEN 1 AND 2000),
  row_kind text NOT NULL CHECK (row_kind IN ('ACCOUNT', 'SYSTEM', 'CONTROL')),
  qbo_account_id text CHECK (length(qbo_account_id) BETWEEN 1 AND 200),
  source_name text NOT NULL CHECK (length(source_name) BETWEEN 1 AND 1000),
  section_code text,
  control_key text CHECK (control_key ~ '^[A-Z][A-Z0-9_]{0,99}$'),
  -- ACCOUNT/SYSTEM: native own-account value (not parent-inclusive subtotal).
  -- CONTROL: native reported total, or NULL if QBO supplies no monetary total.
  reported_amount public.financial_source_amount,
  calculated_amount public.financial_calculated_amount,
  difference numeric GENERATED ALWAYS AS (calculated_amount - reported_amount) STORED,
  CONSTRAINT fin_line_parent_fk FOREIGN KEY
    (snapshot_id, organization_id, company_id, integration_id, statement_type)
    REFERENCES public.financial_statement_snapshots
    (id, organization_id, company_id, integration_id, statement_type)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fin_line_kind_ck CHECK
    ((row_kind = 'ACCOUNT' AND qbo_account_id IS NOT NULL AND section_code IS NOT NULL
       AND control_key IS NULL AND reported_amount IS NOT NULL AND calculated_amount IS NULL)
     OR (row_kind = 'SYSTEM' AND statement_type = 'BALANCE_SHEET' AND qbo_account_id IS NULL
       AND section_code IS NOT NULL AND section_code = 'Equity' AND control_key IS NULL
       AND reported_amount IS NOT NULL AND calculated_amount IS NULL)
     OR (row_kind = 'CONTROL' AND qbo_account_id IS NULL AND section_code IS NULL
       AND control_key IS NOT NULL AND calculated_amount IS NOT NULL)),
  CONSTRAINT fin_line_section_ck CHECK
    (section_code IS NULL
     OR (statement_type = 'PROFIT_AND_LOSS'
         AND section_code IN ('Income', 'COGS', 'Expenses', 'OtherIncome', 'OtherExpenses'))
     OR (statement_type = 'BALANCE_SHEET' AND section_code IN ('Assets', 'Liabilities', 'Equity'))),
  CONSTRAINT fin_line_key_uq UNIQUE (snapshot_id, line_key)
);

CREATE UNIQUE INDEX fin_line_account_uq ON public.financial_statement_lines(snapshot_id, qbo_account_id)
  WHERE row_kind = 'ACCOUNT';
CREATE UNIQUE INDEX fin_line_control_uq ON public.financial_statement_lines(snapshot_id, control_key)
  WHERE row_kind = 'CONTROL';
CREATE INDEX fin_line_company_account_idx ON public.financial_statement_lines
  (organization_id, company_id, integration_id, qbo_account_id, snapshot_id) WHERE row_kind = 'ACCOUNT';

-- Queue identity cannot be repointed after authorization; resolved basis is
-- pinned on first resolution. Runtime still owns the full queue state machine.
CREATE FUNCTION public.financial_job_identity_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF ROW(NEW.id, NEW.batch_id, NEW.organization_id, NEW.company_id, NEW.integration_id,
         NEW.provider, NEW.source_identity, NEW.statement_type, NEW.reporting_month,
         NEW.requested_basis, NEW.requested_by_user_id, NEW.trigger_kind, NEW.schedule_id,
         NEW.scheduled_for_month, NEW.request_key, NEW.created_at)
     IS DISTINCT FROM
     ROW(OLD.id, OLD.batch_id, OLD.organization_id, OLD.company_id, OLD.integration_id,
         OLD.provider, OLD.source_identity, OLD.statement_type, OLD.reporting_month,
         OLD.requested_basis, OLD.requested_by_user_id, OLD.trigger_kind, OLD.schedule_id,
         OLD.scheduled_for_month, OLD.request_key, OLD.created_at) THEN
    RAISE EXCEPTION 'Financial job identity is immutable';
  END IF;
  IF (OLD.accounting_basis IS NOT NULL AND NEW.accounting_basis IS DISTINCT FROM OLD.accounting_basis)
     OR NEW.attempt_count < OLD.attempt_count OR NEW.lease_generation < OLD.lease_generation THEN
    RAISE EXCEPTION 'Financial job basis or fencing sequence cannot be reset';
  END IF;
  RETURN NEW;
END; $fn$;
CREATE TRIGGER fin_job_identity_guard BEFORE UPDATE ON public.financial_sync_jobs
  FOR EACH ROW EXECUTE FUNCTION public.financial_job_identity_guard();

-- Publish in a short transaction after provider requests. Locking the job row
-- fences reclamation; a stale worker, revoked member or changed realm fails.
-- No permanent FK to membership: revoking membership must remain possible.
CREATE FUNCTION public.financial_snapshot_open() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
DECLARE j public.financial_sync_jobs%ROWTYPE; member_role text; source_realm text;
BEGIN
  SELECT * INTO j FROM public.financial_sync_jobs WHERE id = NEW.job_id FOR UPDATE;
  IF NOT FOUND OR j.status <> 'RUNNING'
     OR j.attempt_count <> NEW.job_attempt OR j.lease_id IS DISTINCT FROM NEW.lease_id
     OR j.lease_generation <> NEW.lease_generation OR j.lease_expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'Financial job lease is not valid for publication';
  END IF;
  SELECT role::text INTO member_role FROM public.organization_memberships
    WHERE user_id = j.requested_by_user_id AND organization_id = j.organization_id FOR SHARE;
  IF member_role IS NULL OR member_role NOT IN ('OWNER', 'ADMIN') THEN
    RAISE EXCEPTION 'Financial publication is not authorized';
  END IF;
  SELECT q.realm_id INTO source_realm FROM public.qbo_connections q
    WHERE q.company_id = NEW.company_id AND q.integration_id = NEW.integration_id
      AND encode(sha256(convert_to(q.realm_id, 'UTF8')), 'hex') = NEW.source_identity;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Financial source identity changed';
  END IF;
  -- Same realm advisory namespace/order as existing OAuth/refresh handling.
  -- Fail fast rather than waiting while holding a job or membership row lock.
  IF NOT pg_try_advisory_xact_lock(hashtextextended(source_realm, 0)) THEN
    RAISE EXCEPTION 'Financial source is busy; retry publication' USING ERRCODE = '55P03';
  END IF;
  PERFORM 1 FROM public.companies
    WHERE id = NEW.company_id AND organization_id = NEW.organization_id FOR KEY SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Financial Company scope changed'; END IF;
  PERFORM 1 FROM public.qbo_connections q
    WHERE q.company_id = NEW.company_id AND q.integration_id = NEW.integration_id
      AND encode(sha256(convert_to(q.realm_id, 'UTF8')), 'hex') = NEW.source_identity FOR SHARE;
  IF NOT FOUND OR j.lease_expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'Financial source or lease changed before publication';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.sync_runs r
    WHERE r.id = NEW.sync_run_id AND r.company_id = NEW.company_id
      AND r.integration_id = NEW.integration_id AND r.initiated_by_user_id = j.requested_by_user_id
      AND r.sync_type = 'QBO_FINANCIAL_STATEMENTS') THEN
    RAISE EXCEPTION 'Financial execution run is outside the authorized scope';
  END IF;
  NEW.ingest_xid := pg_current_xact_id();
  NEW.source_payload_sha256 := encode(sha256(convert_to(NEW.source_report::text, 'UTF8')), 'hex');
  RETURN NEW;
END; $fn$;
CREATE TRIGGER fin_snapshot_open BEFORE INSERT ON public.financial_statement_snapshots
  FOR EACH ROW EXECUTE FUNCTION public.financial_snapshot_open();

CREATE FUNCTION public.financial_history_immutable() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  RAISE EXCEPTION 'Financial source history is append-only';
END; $fn$;
CREATE TRIGGER fin_snapshot_immutable BEFORE UPDATE OR DELETE ON public.financial_statement_snapshots
  FOR EACH ROW EXECUTE FUNCTION public.financial_history_immutable();
CREATE TRIGGER fin_line_immutable BEFORE UPDATE OR DELETE ON public.financial_statement_lines
  FOR EACH ROW EXECUTE FUNCTION public.financial_history_immutable();

CREATE FUNCTION public.financial_line_open() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.financial_statement_snapshots s
    WHERE s.id = NEW.snapshot_id AND s.ingest_xid = pg_current_xact_id()) THEN
    RAISE EXCEPTION 'Lines must be inserted with their new snapshot in one transaction';
  END IF;
  RETURN NEW;
END; $fn$;
CREATE TRIGGER fin_line_open BEFORE INSERT ON public.financial_statement_lines
  FOR EACH ROW EXECUTE FUNCTION public.financial_line_open();

-- End-of-transaction sealing: a parent cannot commit without all its lines.
-- This validates basic required control arithmetic, not the truth/authenticity
-- of QBO responses. Native report/header/ID validation remains the parser's job.
CREATE FUNCTION public.financial_snapshot_seal() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
DECLARE line_count integer; bad_controls integer; net numeric;
        assets numeric; liabilities numeric; equity numeric;
BEGIN
  SELECT count(*) INTO line_count FROM public.financial_statement_lines WHERE snapshot_id = NEW.id;
  IF line_count <> NEW.expected_line_count THEN
    RAISE EXCEPTION 'Financial snapshot line count is incomplete';
  END IF;
  IF NEW.quality_status IN ('UNSUPPORTED', 'UNRECONCILED') THEN RETURN NULL; END IF;
  IF NEW.quality_status = 'NO_ACTIVITY' THEN
    IF EXISTS (SELECT 1 FROM public.financial_statement_lines WHERE snapshot_id = NEW.id
      AND ((reported_amount IS NOT NULL AND reported_amount <> 0)
        OR (calculated_amount IS NOT NULL AND calculated_amount <> 0))) THEN
      RAISE EXCEPTION 'No-activity evidence contains monetary activity';
    END IF;
    RETURN NULL; -- Not a claim of exact native-zero reconciliation.
  END IF;
  SELECT count(*) INTO bad_controls FROM public.financial_statement_lines
    WHERE snapshot_id = NEW.id AND row_kind = 'CONTROL'
      AND (reported_amount IS NULL OR difference IS DISTINCT FROM 0::numeric);
  IF bad_controls <> 0 THEN RAISE EXCEPTION 'Reconciled snapshot has mismatched controls'; END IF;
  IF NEW.statement_type = 'PROFIT_AND_LOSS' THEN
    SELECT coalesce(sum(CASE WHEN section_code IN ('Income', 'OtherIncome')
                              THEN reported_amount ELSE -reported_amount END), 0)
      INTO net FROM public.financial_statement_lines
      WHERE snapshot_id = NEW.id AND row_kind = 'ACCOUNT';
    IF NOT EXISTS (SELECT 1 FROM public.financial_statement_lines WHERE snapshot_id = NEW.id
      AND row_kind = 'CONTROL' AND control_key = 'PL_NET_INCOME' AND calculated_amount = net) THEN
      RAISE EXCEPTION 'P&L native net-income control is missing or inconsistent';
    END IF;
  ELSE
    SELECT coalesce(sum(reported_amount) FILTER (WHERE section_code = 'Assets'), 0),
           coalesce(sum(reported_amount) FILTER (WHERE section_code = 'Liabilities'), 0),
           coalesce(sum(reported_amount) FILTER (WHERE section_code = 'Equity'), 0)
      INTO assets, liabilities, equity FROM public.financial_statement_lines
      WHERE snapshot_id = NEW.id AND row_kind IN ('ACCOUNT', 'SYSTEM');
    IF assets <> liabilities + equity
       OR NOT EXISTS (SELECT 1 FROM public.financial_statement_lines WHERE snapshot_id = NEW.id
         AND row_kind = 'CONTROL' AND control_key = 'BS_TOTAL_ASSETS' AND calculated_amount = assets)
       OR NOT EXISTS (SELECT 1 FROM public.financial_statement_lines WHERE snapshot_id = NEW.id
         AND row_kind = 'CONTROL' AND control_key = 'BS_LIABILITIES_EQUITY'
         AND calculated_amount = liabilities + equity) THEN
      RAISE EXCEPTION 'Balance Sheet controls or accounting equation do not reconcile';
    END IF;
  END IF;
  RETURN NULL;
END; $fn$;
CREATE CONSTRAINT TRIGGER fin_snapshot_seal AFTER INSERT ON public.financial_statement_snapshots
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.financial_snapshot_seal();

-- A caller can force the parent seal early with SET CONSTRAINTS. Once the
-- expected count is reached, no later INSERT may invalidate that seal.
-- Check once per inserted batch/affected snapshot, not once per source row.
-- UPDATE/DELETE remain forbidden, and the deferred parent seal still rejects
-- incomplete snapshots. This guard must apply regardless of constraint mode.
CREATE FUNCTION public.financial_line_count_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM (SELECT DISTINCT snapshot_id FROM financial_inserted_lines) inserted
    JOIN public.financial_statement_snapshots s ON s.id = inserted.snapshot_id
    WHERE (SELECT count(*) FROM public.financial_statement_lines l
           WHERE l.snapshot_id = s.id) > s.expected_line_count
  ) THEN
    RAISE EXCEPTION 'Financial snapshot cannot exceed its expected line count';
  END IF;
  RETURN NULL;
END; $fn$;
CREATE TRIGGER fin_line_count_guard AFTER INSERT ON public.financial_statement_lines
  REFERENCING NEW TABLE AS financial_inserted_lines
  FOR EACH STATEMENT EXECUTE FUNCTION public.financial_line_count_guard();

-- No views that aggregate amounts across periods/companies are introduced.
-- No RLS policies or database-role grants are changed by this proposal.
-- Existing application authorization remains mandatory for every read/enqueue.
-- TRUNCATE, superuser/owner trigger bypass, and external DBA writes require
-- separate privilege controls; these triggers are not a tamper-proof audit log.

ROLLBACK; -- Proposal only. No commit path is supplied.
