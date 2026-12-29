BEGIN;

CREATE TABLE IF NOT EXISTS public.ai_status_current (
  provider varchar(50) PRIMARY KEY,
  slot_at timestamptz NOT NULL,
  checked_at timestamptz NOT NULL,
  status varchar(30) NOT NULL,
  description varchar(300) NOT NULL,
  response_time_ms integer,
  retry_after_at timestamptz,
  last_success_at timestamptz,
  last_success_status varchar(30),
  last_success_response_time_ms integer
);

CREATE TABLE IF NOT EXISTS public.ai_status_daily (
  day date NOT NULL,
  provider varchar(50) NOT NULL,
  severity smallint NOT NULL,
  checks integer NOT NULL,
  successful_checks integer NOT NULL,
  operational_checks integer NOT NULL,
  response_time_sum_ms bigint NOT NULL,
  response_samples integer NOT NULL,
  PRIMARY KEY (day, provider)
);

COMMIT;
