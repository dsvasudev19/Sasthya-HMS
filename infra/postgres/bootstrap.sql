-- One-time, cluster-level bootstrap (roles and an empty database).
-- Everything inside the database (schemas, tables, RLS, grants) is created by Prisma migrations only.
-- Run with: psql -d postgres -v migrator_pw=... -v app_pw=... -v backup_pw=... -f infra/postgres/bootstrap.sql
-- Safe to run again: whatever exists is left as it is.

SELECT format('CREATE ROLE hms_migrator LOGIN CREATEDB PASSWORD %L', :'migrator_pw')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hms_migrator') \gexec

SELECT format('CREATE ROLE hms_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD %L', :'app_pw')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hms_app') \gexec

-- Reads everything, writes nothing (but its own log of runs): for backups only. It passes row-level security, because a backup must hold every hospital;
-- nobody else may. Keep its password on the backup job alone.
SELECT format('CREATE ROLE hms_backup LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS PASSWORD %L', :'backup_pw')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hms_backup') \gexec
GRANT pg_read_all_data TO hms_backup;

SELECT 'CREATE DATABASE swasthya_hms OWNER hms_migrator'
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'swasthya_hms') \gexec

-- The app writes timestamps in UTC. On a server whose default zone is not UTC (for example Asia/Kolkata) every new session looked idle at once and
-- was refused at sign-in. Set here so every install behaves the same; running this again changes nothing.
ALTER DATABASE swasthya_hms SET timezone TO 'UTC';

REVOKE ALL ON DATABASE swasthya_hms FROM PUBLIC;
GRANT CONNECT ON DATABASE swasthya_hms TO hms_app, hms_backup;

\connect swasthya_hms
-- No object may live in public: remove the default schema entirely.
DROP SCHEMA IF EXISTS public CASCADE;

\connect postgres
-- Throwaway database Prisma uses to compute migrations (dev only).
SELECT 'CREATE DATABASE swasthya_hms_shadow OWNER hms_migrator'
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'swasthya_hms_shadow') \gexec
