-- Execute once as a database administrator, before applying Flyway migrations.
-- This group role is deliberately NOLOGIN and cannot own tables or bypass RLS.
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gpc_app_runtime') THEN
        CREATE ROLE gpc_app_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION;
    END IF;
END
$$;
ALTER ROLE gpc_app_runtime NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION;
