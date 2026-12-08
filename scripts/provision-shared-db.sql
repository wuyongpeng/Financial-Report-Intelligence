-- Eva shared-Postgres bootstrap.
-- Run once against an existing Postgres instance as a superuser.
-- Creates ONLY database financial_report and role finance_app.
-- Does NOT drop, alter, or touch other databases or roles on the same instance.
--
-- Usage (on the shared host; do NOT run from this agent against production):
--   psql "postgresql://postgres@127.0.0.1:5432/postgres" -v ON_ERROR_STOP=1 \
--     -v finance_app_password='REPLACE_WITH_LONG_RANDOM' \
--     -f scripts/provision-shared-db.sql
-- Then load schema into that database only:
--   psql "postgresql://finance_app:PASSWORD@127.0.0.1:5432/financial_report" \
--     -v ON_ERROR_STOP=1 -f db/init.sql

SELECT current_database() AS connected_as_db;
-- Refuse accidental runs inside another app database.
DO $$
BEGIN
  IF current_database() <> 'postgres' AND current_database() <> 'template1' THEN
    RAISE EXCEPTION 'Connect to postgres (or template1) to provision; refusing database %', current_database();
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finance_app') THEN
    EXECUTE format('CREATE ROLE finance_app LOGIN PASSWORD %L', :'finance_app_password');
  ELSE
    RAISE NOTICE 'role finance_app already exists; password left unchanged';
  END IF;
END $$;

SELECT 'CREATE DATABASE financial_report OWNER finance_app'
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'financial_report')\gexec

GRANT CONNECT ON DATABASE financial_report TO finance_app;
