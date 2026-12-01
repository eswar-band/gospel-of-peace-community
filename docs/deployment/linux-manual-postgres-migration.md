# Linux manual migration for the Render development database

This is the no-additional-service, manual alternative for the temporary development database. It creates no Render web service, worker, or cron job. It does not change the existing website or the root `render.yaml`.

**Target:** `gpc-platform-dev-db-eaoz` / database `gospel_of_peace_dev` / PostgreSQL 16 / Singapore.

Use synthetic development data only. Never put a connection URL, password, or generated secret in Git, chat, screenshots, shell history, or logs.

## 1. Temporarily allow your Linux machine

1. In a terminal, get your current public IPv4 address:

   ```sh
   curl -4 https://api.ipify.org
   echo
   ```

2. Open the [development database in Render](https://dashboard.render.com/d/dpg-dc7b3rbrjlhs739f9c70-a).
3. On the database **Info** page, find **Networking / IP allow list** and add only the IP returned above as `YOUR_IP/32` (for example, one address with a `/32` mask). Do not add `0.0.0.0/0`.
4. Keep this temporary rule only for the migration. At the end, remove it and leave the allow list empty to block external connections again.

If your public IP changes during the process, update the one /32 entry to the new address.

## 2. Install local tools

On Ubuntu/Debian:

```sh
sudo apt-get update
sudo apt-get install -y postgresql-client curl tar ca-certificates
```

Flyway CLI 13.13.0 is the version currently pinned in this repository's PostgreSQL CI workflow. Download it:

```sh
mkdir -p "$HOME/tools"
cd "$HOME/tools"
curl -fL "https://download.red-gate.com/maven/release/com/redgate/flyway/flyway-commandline/13.13.0/flyway-commandline-13.13.0-linux-x64.tar.gz" -o flyway-13.13.0.tar.gz
tar -xzf flyway-13.13.0.tar.gz
export PATH="$HOME/tools/flyway-13.13.0:$PATH"
flyway -v
```

If your Linux machine is ARM64 rather than x86_64, stop and obtain the matching supported Flyway distribution rather than using the x64 archive.

## 3. Set non-secret connection details

In Render, open the database's **Connect** tab and use its **External** connection details. Use the hostname exactly as shown; do not replace it with a resolved IP address. External connections require TLS, so all commands below set `PGSSLMODE=require`.

In your terminal, set the non-secret values (use the exact host and admin username shown by Render):

```sh
export PGHOST='PASTE_EXTERNAL_HOSTNAME'
export PGPORT='5432'
export PGDATABASE='gospel_of_peace_dev'
export PGADMIN_USER='gpc_dev_admin'
export PGSSLMODE='require'
```

Test the connection. Enter the Render database admin password only at the hidden prompt:

```sh
psql -h "$PGHOST" -p "$PGPORT" -U "$PGADMIN_USER" -d "$PGDATABASE" -W -v ON_ERROR_STOP=1 -c "SELECT current_database(), current_user, version();"
```

If this fails, stop and check the allow-list entry, external hostname, username, password, and TLS setting. Do not broaden the allow list to all IPs.

## 4. Create the restricted runtime group role

From the repository root on the `feature/multi-tenant-architecture` branch, execute the checked-in bootstrap script as the database administrator:

```sh
cd /path/to/gospel-of-peace-community
git switch feature/multi-tenant-architecture
PGSSLMODE=require psql -h "$PGHOST" -p "$PGPORT" -U "$PGADMIN_USER" -d "$PGDATABASE" -W -v ON_ERROR_STOP=1 -f platform/database/bootstrap/001_create_runtime_role.sql
```

This creates the non-login, non-superuser `gpc_app_runtime` group role used by row-level security and runtime grants.

## 5. Create the dedicated migration login

Open an interactive administrator session:

```sh
PGSSLMODE=require psql -h "$PGHOST" -p "$PGPORT" -U "$PGADMIN_USER" -d "$PGDATABASE" -W
```

At the `psql` prompt, run:

```sql
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gpc_migrator') THEN
        CREATE ROLE gpc_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION;
    END IF;
END
$$;
GRANT CONNECT ON DATABASE gospel_of_peace_dev TO gpc_migrator;
GRANT USAGE, CREATE ON SCHEMA public TO gpc_migrator;
\password gpc_migrator
\q
```

The `\\password` command prompts for the new password without placing it in SQL history. Generate a strong, unique password and store it in your password manager. This credential is only for Flyway migrations.

## 6. Validate and apply migrations

Return to the repository root. Set Flyway's connection settings in environment variables so the password is not passed as a command-line argument:

```sh
export FLYWAY_URL="jdbc:postgresql://${PGHOST}:${PGPORT}/${PGDATABASE}?sslmode=require"
export FLYWAY_USER='gpc_migrator'
read -rsp "Migration password: " FLYWAY_PASSWORD
echo
export FLYWAY_PASSWORD
export FLYWAY_LOCATIONS='filesystem:platform/database/migrations'

flyway validate
flyway migrate
flyway validate
```

All three commands must complete successfully. If validation or migration fails, stop and retain the error output with passwords and connection strings removed. Do not edit an already-applied migration; correct issues with a new forward migration.

## 7. Create the separate application runtime login

After migrations succeed, open another administrator session:

```sh
PGSSLMODE=require psql -h "$PGHOST" -p "$PGPORT" -U "$PGADMIN_USER" -d "$PGDATABASE" -W
```

At the `psql` prompt:

```sql
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gpc_app_login') THEN
        CREATE ROLE gpc_app_login LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
    END IF;
END
$$;
GRANT CONNECT ON DATABASE gospel_of_peace_dev TO gpc_app_login;
GRANT gpc_app_runtime TO gpc_app_login;
\password gpc_app_login
\q
```

This is the future API's restricted database login. It must not be the Render administrator or `gpc_migrator` account. Store its unique password securely; do not send it in chat or commit it. Do not configure the API yet—we will do that only after checking the migration and runtime-role results.

## 8. Verify role restrictions

As the administrator, run:

```sh
PGSSLMODE=require psql -h "$PGHOST" -p "$PGPORT" -U "$PGADMIN_USER" -d "$PGDATABASE" -W -v ON_ERROR_STOP=1 -c "SELECT rolname, rolsuper, rolcreatedb, rolcreaterole, rolbypassrls FROM pg_roles WHERE rolname IN ('gpc_app_runtime','gpc_migrator','gpc_app_login') ORDER BY rolname;"
```

For all three roles, the four privilege columns must be `false`. The runtime group must be `NOLOGIN`; the migration and app accounts are login roles. The migration account is intentionally separate from the app account.

The repository's RLS integration test is already run against disposable PostgreSQL 16 in GitHub Actions. Do not run its fixture script against this shared development database.

## 9. Close external access again

After the migration and role verification succeed:

1. Return to the database's **Info → Networking / IP allow list** page in Render.
2. Remove the temporary `YOUR_IP/32` entry and save.
3. Confirm the list is empty. Empty means external access is blocked; Render services in the same region can still use the internal connection URL.

Then clean up local environment variables:

```sh
unset FLYWAY_PASSWORD FLYWAY_URL FLYWAY_USER FLYWAY_LOCATIONS
unset PGHOST PGPORT PGDATABASE PGADMIN_USER PGSSLMODE
```

Do not paste credentials into ChatGPT. When finished, share only whether each validation/migration command succeeded and any redacted error text. The free database is temporary and expires on its Render lifecycle date; it is not the production database.
