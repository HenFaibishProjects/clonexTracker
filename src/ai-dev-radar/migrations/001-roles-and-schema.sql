BEGIN;

CREATE ROLE ai_dev_radar_owner NOLOGIN;
CREATE ROLE ai_dev_radar_writer LOGIN CONNECTION LIMIT 8;
CREATE ROLE ai_dev_radar_reader LOGIN CONNECTION LIMIT 8;

GRANT ai_dev_radar_owner TO CURRENT_USER;
CREATE SCHEMA ai_dev_radar AUTHORIZATION ai_dev_radar_owner;
GRANT USAGE ON SCHEMA ai_dev_radar TO ai_dev_radar_writer, ai_dev_radar_reader;

ALTER DEFAULT PRIVILEGES FOR ROLE ai_dev_radar_owner IN SCHEMA ai_dev_radar
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ai_dev_radar_writer;
ALTER DEFAULT PRIVILEGES FOR ROLE ai_dev_radar_owner IN SCHEMA ai_dev_radar
  GRANT SELECT ON TABLES TO ai_dev_radar_reader;

ALTER ROLE ai_dev_radar_writer SET search_path = ai_dev_radar;
ALTER ROLE ai_dev_radar_writer SET statement_timeout = '15s';
ALTER ROLE ai_dev_radar_writer SET lock_timeout = '5s';
ALTER ROLE ai_dev_radar_writer SET idle_in_transaction_session_timeout = '30s';

ALTER ROLE ai_dev_radar_reader SET search_path = ai_dev_radar;
ALTER ROLE ai_dev_radar_reader SET statement_timeout = '10s';
ALTER ROLE ai_dev_radar_reader SET idle_in_transaction_session_timeout = '30s';
ALTER ROLE ai_dev_radar_reader SET default_transaction_read_only = on;

COMMIT;
