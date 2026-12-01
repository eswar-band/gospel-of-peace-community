#!/usr/bin/env bash
set -Eeuo pipefail

: "${DATABASE_URL:?DATABASE_URL must be set by the Render Blueprint}"
: "${MIGRATION_DATABASE_PASSWORD:?MIGRATION_DATABASE_PASSWORD must be set by Render}"

readonly MIGRATION_DATABASE_USER="gpc_migrator"
readonly DATABASE_NAME="gospel_of_peace_dev"

echo "Bootstrapping the restricted application role group..."
psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 \
  -f /workspace/bootstrap/001_create_runtime_role.sql

echo "Preparing the dedicated migration login..."
psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 \
  -v migration_password="$MIGRATION_DATABASE_PASSWORD" <<'SQL'
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gpc_migrator') THEN
        CREATE ROLE gpc_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION;
    END IF;
END
$$;
SELECT format('ALTER ROLE gpc_migrator WITH LOGIN PASSWORD %L', :'migration_password') \gexec
GRANT CONNECT ON DATABASE gospel_of_peace_dev TO gpc_migrator;
GRANT USAGE, CREATE ON SCHEMA public TO gpc_migrator;
SQL

case "$DATABASE_URL" in
  postgres://*)
    database_authority_and_path="${DATABASE_URL#postgres://}"
    ;;
  postgresql://*)
    database_authority_and_path="${DATABASE_URL#postgresql://}"
    ;;
  *)
    echo "DATABASE_URL must use the postgres:// or postgresql:// scheme." >&2
    exit 1
    ;;
esac

# Strip the administrator credentials from the URL. Flyway receives its own
# dedicated username/password separately and connects over Render's private network.
database_host_and_path="${database_authority_and_path#*@}"
readonly MIGRATION_JDBC_URL="jdbc:postgresql://${database_host_and_path}"

echo "Validating the migration set..."
flyway \
  -url="$MIGRATION_JDBC_URL" \
  -user="$MIGRATION_DATABASE_USER" \
  -password="$MIGRATION_DATABASE_PASSWORD" \
  -locations="filesystem:/workspace/migrations" \
  validate

echo "Applying database migrations..."
flyway \
  -url="$MIGRATION_JDBC_URL" \
  -user="$MIGRATION_DATABASE_USER" \
  -password="$MIGRATION_DATABASE_PASSWORD" \
  -locations="filesystem:/workspace/migrations" \
  migrate

echo "Verifying the applied migrations..."
flyway \
  -url="$MIGRATION_JDBC_URL" \
  -user="$MIGRATION_DATABASE_USER" \
  -password="$MIGRATION_DATABASE_PASSWORD" \
  -locations="filesystem:/workspace/migrations" \
  validate

echo "Development database bootstrap and migrations completed."
