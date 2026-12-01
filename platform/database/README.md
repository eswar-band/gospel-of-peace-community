# PostgreSQL database workflow

This directory contains SQL migrations, role bootstrap scripts and disposable-database isolation tests. It does not provision or connect to a production database.

## Tooling decision

Use **Flyway Community Edition** as the SQL-first migration runner. It provides ordered SQL migrations, checksum validation and database-level coordination. Migration execution is an explicit release step; application startup must never run migrations automatically.

- Migration naming: V<version>__<description>.sql
- Location: platform/database/migrations/
- Applied migration files are immutable. Correct them with a new forward migration.
- Pin and review an exact Flyway CLI/container patch version in CI and deployment configuration before production; do not rely on a floating image tag.
- Use a dedicated migration credential. The web application must never receive it.

## Development database bootstrap

The temporary Render bootstrap job is defined in `deploy/render-db-bootstrap.yaml` and uses the Docker runner in `platform/database/runner/`.

- It connects to the development database over Render's private network; the database public IP allowlist remains empty.
- It uses the database administrator connection only for the one-time role bootstrap.
- It creates/updates a dedicated `gpc_migrator` login using a Render-generated secret, grants that login only database connectivity and schema creation, then runs Flyway with that dedicated credential.
- The job applies the restricted `gpc_app_runtime` group role before migrations. The web application must later use its own restricted login and must never receive either the database administrator or migration credential.
- The cron service is manually triggered. Its schedule is only a fallback and must be removed from Render after the one-time run.
- Render cron jobs have a minimum monthly charge; delete the temporary cron service immediately after successful verification. Do not leave it running as a recurring job.

## One-time database role bootstrap

As a database administrator, execute bootstrap/001_create_runtime_role.sql once in each environment before applying migrations. Then grant the environment-specific application login membership in gpc_app_runtime using the platform's secret-management process. Do not commit login passwords or connection strings.

The runtime group is NOLOGIN, is not a table owner, and has no superuser, role-creation, database-creation or RLS-bypass capability. The migration credential owns schema objects and is kept separate from the web service. The authentication migrations grant narrowly scoped runtime access to global identity, session, MFA and action-token records. The runtime role cannot modify platform role assignments or update/delete/truncate audit logs.

## Apply migrations

With Flyway installed and migration database connection details supplied securely:

~~~sh
flyway -url="$MIGRATION_DATABASE_URL" -user="$MIGRATION_DATABASE_USER" -password="$MIGRATION_DATABASE_PASSWORD" -locations="filesystem:platform/database/migrations" validate
flyway -url="$MIGRATION_DATABASE_URL" -user="$MIGRATION_DATABASE_USER" -password="$MIGRATION_DATABASE_PASSWORD" -locations="filesystem:platform/database/migrations" migrate
~~~

Do not put credentials in shell history, logs, CI output or committed files. Configure lock and statement timeouts for the migration connection through the environment's approved PostgreSQL connection options. Review every migration and its operational impact before production execution.

## Run the RLS integration test

Use a disposable PostgreSQL database with migrations already applied. The disposable test connection must have database-administrator/superuser privileges for fixture setup (the tables use FORCE ROW LEVEL SECURITY) and be able to SET ROLE gpc_app_runtime. Never use this elevated connection for the application runtime or against production.

~~~sh
psql "$TEST_DATABASE_URL" -v ON_ERROR_STOP=1 -f platform/database/tests/rls-isolation.sql
~~~

The test creates two tenants and fixture records, switches to the restricted runtime role, checks missing-context denial, verifies tenant A cannot read/update tenant B membership or audit rows, checks a cross-tenant insert is rejected, confirms active verified hostnames are visible to the pre-tenant resolver, verifies the runtime role cannot update/delete/truncate audit logs, and confirms a registered Super Admin actor can create a platform audit event. It rolls back all fixtures.

## Tenant context contract

After resolving a verified active hostname and authorizing the user's membership, the backend must begin a database transaction and set tenant context transaction-locally:

~~~sql
SELECT set_config('app.tenant_id', $1, true);
~~~

The third argument true makes the setting local to the current transaction. All tenant-scoped queries must run on that same transaction/connection. Never set a session-level tenant value on a pooled connection. Background jobs and webhook handlers must establish tenant context from validated server-side records.

The custom setting is a defense-in-depth boundary, not a defense against arbitrary SQL execution using a compromised database credential. Parameterized queries, strict server authorization, a restricted runtime role and RLS are all required.

## Scope and known follow-ups

Migration V0008 creates the encrypted security-email outbox with deduplication keys, bounded retry state, worker leases and restricted runtime grants. Migrations V0001-V0005 create global users, tenants, tenant-domain routing, platform role assignments, tenant memberships, sessions, email action tokens, Super Admin TOTP MFA/recovery-code storage, and audit policies. V0003 adds 30-minute idle expiry and an immutable audit trigger. V0004 permits platform audit inserts only when the actor is a registered Super Admin. V0005 records the timestamp of MFA proof on the session so sensitive MFA re-enrollment requires recent verification. Invitations, tenant branding, registration settings, content modules and their policies are not included yet. Add each domain only after its data classification, retention, constraints and access model are reviewed.

The domain table intentionally exposes only verified active hostnames to the tenant resolver before tenant context exists. Its write policy is tenant-context scoped; platform-level domain administration must use an explicitly authorized service path. Platform audit rows with a null tenant are not visible through the tenant-scoped runtime policy and require a separately authorized platform audit access path.

Before production: add CI execution of the RLS test, pin exact tool versions, review grants for every new table, validate provider-region/data-residency requirements, configure backups/restore tests, and perform security review. No production database has been provisioned or migrated.
