# Windows PowerShell manual migration for the Render development database

This is the no-additional-service, manual alternative for the temporary development database. It creates no Render web service, worker, or cron job. It does not change the existing website or the root `render.yaml`.

**Target:** `gpc-platform-dev-db-eaoz` / database `gospel_of_peace_dev` / PostgreSQL 16 / Singapore.

Use synthetic development data only. Never put a connection URL, password, or generated secret in Git, chat, screenshots, shell history, or logs.

These steps use Windows PowerShell 5.1 or PowerShell 7 on a 64-bit Windows computer.

## 1. Temporarily allow your Windows computer

1. Open PowerShell.
2. Get your current public IPv4 address:

   ```powershell
   (Invoke-RestMethod -Uri 'https://api.ipify.org').Trim()
   ```

3. Open the [development database in Render](https://dashboard.render.com/d/dpg-dc7b3rbrjlhs739f9c70-a).
4. On the database **Info** page, find **Networking / IP allow list** and add only the IP returned above as `YOUR_IP/32` (for example, one address with a `/32` mask). Do not add `0.0.0.0/0`.
5. Keep this temporary rule only for the migration. At the end, remove it and leave the allow list empty to block external connections again.

If your public IP changes during the process, update the one `/32` entry to the new address.

## 2. Install PostgreSQL client and Flyway

### PostgreSQL command-line client

Install PostgreSQL 16 for Windows from the [official PostgreSQL Windows download page](https://www.postgresql.org/download/windows/). In the installer, make sure **Command Line Tools** is selected. You can deselect pgAdmin and Stack Builder if you do not need them.

After installation, open a **new** PowerShell window and check:

```powershell
psql --version
```

If PowerShell says `psql` is not recognized, add the PostgreSQL `bin` folder to the current session's PATH (adjust the version/folder if yours differs):

```powershell
$env:Path += ';C:\Program Files\PostgreSQL\16\bin'
psql --version
```

### Flyway CLI

Download the pinned Flyway 13.13.0 Windows x64 ZIP from the [official Flyway distribution](https://download.red-gate.com/maven/release/com/redgate/flyway/flyway-commandline/13.13.0/flyway-commandline-13.13.0-windows-x64.zip).

Extract it, for example, to `C:\Tools\flyway-13.13.0`. Then add its `flyway-13.13.0\` folder to this PowerShell session's PATH (adjust if you extracted it elsewhere):

```powershell
$env:Path += ';C:\Tools\flyway-13.13.0'
flyway -v
```

If the downloaded archive has a different top-level folder name, use the folder that contains `flyway.cmd`.

## 3. Set the database connection details

In Render, open the database's **Connect** tab and use its **External** connection details. Use the hostname exactly as shown; do not replace it with a resolved IP address. External connections require TLS.

Set the non-secret values below, replacing only the hostname with the exact external hostname shown by Render:

```powershell
$env:PGHOST = 'PASTE_EXTERNAL_HOSTNAME'
$env:PGPORT = '5432'
$env:PGDATABASE = 'gospel_of_peace_dev'
$env:PGADMIN_USER = 'gpc_dev_admin'
$env:PGSSLMODE = 'require'
```

Test the connection. PowerShell will prompt for the administrator password; type it into the hidden prompt:

```powershell
psql -h $env:PGHOST -p $env:PGPORT -U $env:PGADMIN_USER -d $env:PGDATABASE -W -v ON_ERROR_STOP=1 -c "SELECT current_database(), current_user, version();"
```

If this fails, stop and check the allow-list entry, external hostname, username, password, and TLS setting. Do not broaden the allow list to all IPs.

## 4. Clone or update the repository

If you already have the repository locally, open PowerShell in its folder and run:

```powershell
git fetch origin
git switch feature/multi-tenant-architecture
git pull --ff-only origin feature/multi-tenant-architecture
```

If you do not have it yet:

```powershell
git clone https://github.com/eswar-band/gospel-of-peace-community.git
Set-Location .\gospel-of-peace-community
git switch feature/multi-tenant-architecture
```

Confirm you are on the correct branch and in the repository root:

```powershell
git branch --show-current
Test-Path .\platform\database\bootstrap\001_create_runtime_role.sql
```

The branch should be `feature/multi-tenant-architecture` and the final command should return `True`.

## 5. Create the restricted runtime group role

Execute the checked-in bootstrap script as the database administrator:

```powershell
psql -h $env:PGHOST -p $env:PGPORT -U $env:PGADMIN_USER -d $env:PGDATABASE -W -v ON_ERROR_STOP=1 -f .\platform\database\bootstrap\001_create_runtime_role.sql
```

This creates the non-login, non-superuser `gpc_app_runtime` group role used by row-level security and runtime grants.

## 6. Create the dedicated migration login

Open an interactive administrator session:

```powershell
psql -h $env:PGHOST -p $env:PGPORT -U $env:PGADMIN_USER -d $env:PGDATABASE -W
```

At the `psql` prompt, enter:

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

## 7. Validate and apply migrations

Make sure PowerShell's current directory is the repository root. Set the Flyway connection settings:

```powershell
$env:FLYWAY_URL = "jdbc:postgresql://$($env:PGHOST):$($env:PGPORT)/$($env:PGDATABASE)?sslmode=require"
$env:FLYWAY_USER = 'gpc_migrator'
$env:FLYWAY_LOCATIONS = 'filesystem:platform/database/migrations'
```

Read the migration password without displaying it, then pass it to Flyway through the process environment:

```powershell
$securePassword = Read-Host 'Migration password' -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)
try {
    $env:FLYWAY_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
}
finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
    $securePassword.Dispose()
}
```

Run validation, migration, and validation again:

```powershell
flyway validate
if ($LASTEXITCODE -ne 0) { throw 'Flyway validation failed. Stop here.' }

flyway migrate
if ($LASTEXITCODE -ne 0) { throw 'Flyway migration failed. Stop here and review the redacted error.' }

flyway validate
if ($LASTEXITCODE -ne 0) { throw 'Final Flyway validation failed. Stop here.' }
```

All three commands must complete successfully. If validation or migration fails, stop and retain the error output with passwords and connection strings removed. Do not edit an already-applied migration; correct issues with a new forward migration.

## 8. Create the separate application runtime login

After migrations succeed, open another administrator session:

```powershell
psql -h $env:PGHOST -p $env:PGPORT -U $env:PGADMIN_USER -d $env:PGDATABASE -W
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

## 9. Verify role restrictions

As the administrator, run:

```powershell
psql -h $env:PGHOST -p $env:PGPORT -U $env:PGADMIN_USER -d $env:PGDATABASE -W -v ON_ERROR_STOP=1 -c "SELECT rolname, rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolbypassrls FROM pg_roles WHERE rolname IN ('gpc_app_runtime','gpc_migrator','gpc_app_login') ORDER BY rolname;"
```

For all three roles, `rolsuper`, `rolcreatedb`, `rolcreaterole`, and `rolbypassrls` must be `false`. The runtime group must have `rolcanlogin=false`; the migration and app accounts should have `rolcanlogin=true`.

The repository's RLS integration test is already run against disposable PostgreSQL 16 in GitHub Actions. Do not run its fixture script against this shared development database.

## 10. Close external access and clear local variables

After migration and role verification succeed:

1. Return to the database's **Info → Networking / IP allow list** page in Render.
2. Remove the temporary `YOUR_IP/32` entry and save.
3. Confirm the list is empty. Empty means external access is blocked; Render services in the same region can still use the internal connection URL.

Clear the connection and password environment variables from this PowerShell session:

```powershell
Remove-Item Env:FLYWAY_PASSWORD, Env:FLYWAY_URL, Env:FLYWAY_USER, Env:FLYWAY_LOCATIONS -ErrorAction SilentlyContinue
Remove-Item Env:PGHOST, Env:PGPORT, Env:PGDATABASE, Env:PGADMIN_USER, Env:PGSSLMODE -ErrorAction SilentlyContinue
```

Do not paste credentials into ChatGPT. When finished, share only whether each validation/migration command succeeded and any redacted error text. The free database is temporary and expires on its Render lifecycle date; it is not the production database.
