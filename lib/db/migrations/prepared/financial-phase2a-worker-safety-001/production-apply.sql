-- financial-phase2a-worker-safety-001 packaged as ONE statement for the Replit production SQL editor.
-- Body = migration.sql lines 8-497 unchanged (sha256 1a070cb0...7430152 for the full file); BEGIN/COMMIT removed because a single DO statement is already all-or-nothing.
-- It refuses to run if any of the objects already exist, so running it twice changes nothing.
DO $migration$
BEGIN
  IF to_regtype('public.financial_source_amount') IS NOT NULL OR to_regclass('public.financial_sync_jobs') IS NOT NULL THEN
    RAISE EXCEPTION 'Financial statement objects already exist; nothing was changed.';
  END IF;
  EXECUTE $body$
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
CREATE DOMAIN public.financial_source_amount AS numeric
  CHECK (VALUE > -10000000000000000
     AND VALUE < 10000000000000000
     AND VALUE = trunc(VALUE, 8));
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
     requested_basis text CHECK (requested_basis IN ('Cash', 'Accrual')),
  authorized_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  enabled boolean NOT NULL DEFAULT false,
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
     scheduled_for_month date CHECK
    (extract(day FROM scheduled_for_month) = 1
     AND scheduled_for_month >= DATE '1900-01-01' AND scheduled_for_month < DATE '2200-01-01'),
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
     period_month date NOT NULL CHECK
    (extract(day FROM period_month) = 1
     AND period_month >= DATE '1899-01-01' AND period_month < DATE '2200-01-01'),
  period_start date,
  period_end date NOT NULL,
  accounting_basis text NOT NULL CHECK (accounting_basis IN ('Cash', 'Accrual')),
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
    (id, organization_id, company_id, integration_id, statement_type, expected_line_count)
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
        line_ordinal integer NOT NULL,
  snapshot_expected_line_count integer NOT NULL
    CHECK (snapshot_expected_line_count BETWEEN 1 AND 100100),
  line_key text NOT NULL CHECK (length(line_key) BETWEEN 1 AND 300),
  source_path text NOT NULL CHECK (length(source_path) BETWEEN 1 AND 2000),
  row_kind text NOT NULL CHECK (row_kind IN ('ACCOUNT', 'SYSTEM', 'CONTROL')),
  qbo_account_id text CHECK (length(qbo_account_id) BETWEEN 1 AND 200),
  source_name text NOT NULL CHECK (length(source_name) BETWEEN 1 AND 1000),
  section_code text,
  control_key text CHECK (control_key ~ '^[A-Z][A-Z0-9_]{0,99}$'),
        reported_amount public.financial_source_amount,
  calculated_amount public.financial_calculated_amount,
  difference numeric GENERATED ALWAYS AS (calculated_amount - reported_amount) STORED,
  CONSTRAINT fin_line_parent_fk FOREIGN KEY
    (snapshot_id, organization_id, company_id, integration_id, statement_type, snapshot_expected_line_count)
    REFERENCES public.financial_statement_snapshots
    (id, organization_id, company_id, integration_id, statement_type, expected_line_count)
    ON UPDATE RESTRICT ON DELETE RESTRICT NOT DEFERRABLE,
  CONSTRAINT fin_line_ordinal_ck CHECK
    (line_ordinal >= 0 AND line_ordinal < snapshot_expected_line_count),
  CONSTRAINT fin_line_ordinal_uq UNIQUE (snapshot_id, line_ordinal) NOT DEFERRABLE,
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
CREATE FUNCTION public.financial_job_worker_state_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
DECLARE claimable boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'QUEUED' OR NEW.attempt_count <> 0 OR NEW.lease_generation <> 0
       OR NEW.lease_id IS NOT NULL OR NEW.lease_expires_at IS NOT NULL
       OR NEW.accounting_basis IS NOT NULL OR NEW.started_at IS NOT NULL
       OR NEW.finished_at IS NOT NULL THEN
      RAISE EXCEPTION 'Financial jobs must begin queued without an execution lease';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.max_attempts <> OLD.max_attempts THEN
    RAISE EXCEPTION 'Financial retry budget is immutable';
  END IF;
  IF NEW.status = 'RUNNING' THEN
    claimable :=
      (OLD.status IN ('QUEUED','RETRY_WAIT') AND OLD.available_at <= clock_timestamp())
      OR (OLD.status = 'RUNNING' AND OLD.lease_expires_at <= clock_timestamp());
    IF NOT claimable OR OLD.attempt_count >= OLD.max_attempts
       OR NEW.attempt_count <> OLD.attempt_count + 1
       OR NEW.lease_generation <> OLD.lease_generation + 1
       OR NEW.lease_id IS NULL OR NEW.lease_id IS NOT DISTINCT FROM OLD.lease_id
       OR NEW.lease_expires_at IS NULL OR NEW.lease_expires_at <= clock_timestamp()
       OR NEW.lease_expires_at > clock_timestamp() + interval '120 seconds'
       OR NEW.started_at IS NULL OR NEW.finished_at IS NOT NULL THEN
      RAISE EXCEPTION 'Financial claim requires a fresh, advancing, bounded lease';
    END IF;
  ELSE
    IF NEW.attempt_count <> OLD.attempt_count
       OR NEW.lease_generation <> OLD.lease_generation
       OR NEW.started_at IS DISTINCT FROM OLD.started_at THEN
      RAISE EXCEPTION 'Financial execution sequence can advance only during claiming';
    END IF;
    IF OLD.status = 'RUNNING' THEN
      IF NEW.status NOT IN ('SUCCEEDED','RETRY_WAIT','RECONNECT_REQUIRED','FAILED','CANCELLED')
         OR NOT (OLD.lease_expires_at > clock_timestamp()
           OR (NEW.status='FAILED' AND OLD.lease_expires_at <= clock_timestamp()
               AND OLD.attempt_count >= OLD.max_attempts)) THEN
        RAISE EXCEPTION 'Financial completion requires a current lease';
      END IF;
      IF NEW.status IN ('RETRY_WAIT','RECONNECT_REQUIRED') AND OLD.attempt_count >= OLD.max_attempts THEN
        RAISE EXCEPTION 'Financial retry budget is exhausted';
      END IF;
    ELSIF OLD.status='RECONNECT_REQUIRED' AND NEW.status='QUEUED'
          AND OLD.attempt_count < OLD.max_attempts THEN
      NULL; -- Explicit, reauthorized resume; no budget/generation reset.
    ELSIF OLD.status IN ('QUEUED','RETRY_WAIT') AND NEW.status='FAILED'
          AND OLD.attempt_count >= OLD.max_attempts AND OLD.available_at <= clock_timestamp() THEN
      NULL; -- Exhaustion sweep may close a due job but must not create an attempt.
    ELSE
      RAISE EXCEPTION 'Financial job transition is not permitted';
    END IF;
  END IF;
  RETURN NEW;
END;
$fn$;
CREATE TRIGGER fin_job_worker_state_guard
BEFORE INSERT OR UPDATE ON public.financial_sync_jobs
FOR EACH ROW EXECUTE FUNCTION public.financial_job_worker_state_guard();
CREATE FUNCTION public.financial_job_success_bundle() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
DECLARE total integer; currencies integer; fiscal_starts integer; valid boolean;
        current_month integer; previous_month integer; previous_year integer; ytd integer; as_of_count integer;
BEGIN
  IF OLD.status <> 'RUNNING' OR OLD.lease_expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'Financial success validation requires the publication lease';
  END IF;
  SELECT count(*), count(DISTINCT s.currency), count(DISTINCT s.fiscal_year_start_month),
    bool_and(s.quality_status='RECONCILED' AND NOT s.no_report_data
      AND s.lease_id=OLD.lease_id AND s.lease_generation=OLD.lease_generation
      AND s.ingest_xid=pg_current_xact_id()
      AND s.organization_id=NEW.organization_id AND s.company_id=NEW.company_id
      AND s.integration_id=NEW.integration_id AND s.source_identity=NEW.source_identity
      AND s.statement_type=NEW.statement_type AND s.requested_month=NEW.reporting_month
      AND s.accounting_basis=NEW.accounting_basis AND s.currency IS NOT NULL
      AND s.expected_line_count>0
      AND s.expected_line_count=(SELECT count(*) FROM public.financial_statement_lines l WHERE l.snapshot_id=s.id)),
    count(*) FILTER (WHERE s.period_kind='MONTHLY' AND s.period_month=NEW.reporting_month),
    count(*) FILTER (WHERE s.period_kind='MONTHLY' AND s.period_month=(NEW.reporting_month-interval '1 month')::date),
    count(*) FILTER (WHERE s.period_kind='MONTHLY' AND s.period_month=(NEW.reporting_month-interval '1 year')::date),
    count(*) FILTER (WHERE s.period_kind='FISCAL_YTD' AND s.period_month=NEW.reporting_month),
    count(*) FILTER (WHERE s.period_kind='AS_OF' AND s.period_month=NEW.reporting_month)
  INTO total,currencies,fiscal_starts,valid,current_month,previous_month,previous_year,ytd,as_of_count
  FROM public.financial_statement_snapshots s
  WHERE s.job_id=NEW.id AND s.job_attempt=OLD.attempt_count;
  IF valid IS DISTINCT FROM true OR currencies<>1 OR fiscal_starts<>1
     OR (NEW.statement_type='PROFIT_AND_LOSS'
       AND (total<>4 OR current_month<>1 OR previous_month<>1 OR previous_year<>1 OR ytd<>1 OR as_of_count<>0))
     OR (NEW.statement_type='BALANCE_SHEET' AND (total<>1 OR as_of_count<>1)) THEN
    RAISE EXCEPTION 'Financial success requires the complete reconciled attempt bundle';
  END IF;
  RETURN NULL;
END;
$fn$;
CREATE CONSTRAINT TRIGGER fin_job_success_bundle
AFTER UPDATE ON public.financial_sync_jobs
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (NEW.status='SUCCEEDED' AND OLD.status IS DISTINCT FROM NEW.status)
EXECUTE FUNCTION public.financial_job_success_bundle();
$body$;
END
$migration$;
