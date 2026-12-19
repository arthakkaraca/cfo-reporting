-- REVIEW ONLY. NOT EXECUTED. Requires separately approved corrected Phase 2A
-- base schema (SHA-256 9aa325a67d3ca5d36ec3aab748be67b631571436e0fcc25d097e8165fe9f8ed0).
-- Incremental optional defense-in-depth; NOT an alternative base migration.
-- No columns/domains/keys/Drizzle declarations change. No jobs are activated.
-- Preserve this proposal. A future approved execution copy must remove this
-- intentional blocker and replace the final ROLLBACK, with its own reviewed hash.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
DO $review_only$
BEGIN
  RAISE EXCEPTION 'REVIEW ONLY: financial worker safety SQL is not approved for execution';
END;
$review_only$;

-- Existing financial_job_identity_guard remains installed and unchanged.
-- No lease heartbeat/extension: every execution attempt requires a fresh claim.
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

-- Independent DB gate for trusted-writer mistakes/direct completion updates.
-- Uses OLD lease tuple because a successful job clears its live lease fields.
-- This supplements, and MUST NOT replace, the corrected snapshot sealing,
-- immutable history, count-pin and ordinal protections.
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

-- Reviewer warning: even a deferred expiry check is not an unconditional final
-- COMMIT hook; it can be flushed early. Worker transaction bounds and locking
-- remain necessary. This proposal does not grant/revoke privileges or add RLS.
ROLLBACK;
