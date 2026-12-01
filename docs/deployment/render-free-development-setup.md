# Render free development environment

## Scope and safety

This setup is for development and automated/manual testing only. It is not production-ready and must never contain real member, prayer, child-care, healthcare, donation or other sensitive personal data.

The separate Blueprint is `deploy/render-multitenant-dev.yaml`. It provisions only a temporary free PostgreSQL database in Singapore. It does not modify the existing root `render.yaml`, the Gospel of Peace static site, or any other Render service.

The free database is temporary (Render documents a 30-day lifetime). Treat it as disposable. Keep all schema changes in the versioned SQL migrations in Git; keep only synthetic fixtures in the database. Export any non-sensitive test fixtures you need to retain before expiry, and be prepared to recreate the database and reapply migrations.

## Why the Blueprint initially creates only the database

The application must connect with a restricted login that is a member of `gpc_app_runtime`, not the database administrator account supplied by Render. The role bootstrap and Flyway migrations must run before the API is connected. The Blueprint therefore deliberately avoids wiring Render's administrator connection string into the API.

The free setup also omits a hosted background worker. The email-outbox worker requires the migrated `email_outbox` table and real SES credentials. During early development, use mocked email delivery in tests; do not enable real email delivery or create production SES credentials for this environment. Run the worker locally only after the database has been bootstrapped/migrated and secure connectivity has been deliberately configured.

## 1. Create the development database

1. Open the Render Dashboard and choose **New > Blueprint**.
2. Select this repository and branch: `feature/multi-tenant-architecture`.
3. Set the Blueprint file path to `deploy/render-multitenant-dev.yaml` (not the root `render.yaml`).
4. Review the Blueprint preview. It should show exactly one new PostgreSQL database named `gpc-platform-dev-db`, on the Free plan in Singapore.
5. Create the database only after reviewing the preview. Do not select or modify the existing static site.
6. Confirm the database is in the Singapore region and retain its internal connection details securely.

The Blueprint sets `ipAllowList: []` so the database is not exposed to public network clients. Use a temporary, tightly restricted access path for bootstrap/migrations if required by your operating setup; do not open it to all IP addresses. If the migration runner cannot reach the private database, stop and choose a secure migration path rather than exposing the database broadly.

## 2. Bootstrap roles and apply migrations

Follow `platform/database/README.md` exactly:

1. Connect as the database administrator through an approved secure path.
2. Execute `platform/database/bootstrap/001_create_runtime_role.sql` once.
3. Create a unique environment-specific login role (for example `gpc_app_login`) with a strong randomly generated password and grant it membership in `gpc_app_runtime`. Do not commit the password or place it in chat, source control, logs or shell history.
4. Apply all reviewed migrations in `platform/database/migrations/` using the pinned Flyway CLI version used by CI (13.13.0 at the time this runbook was written). Run `flyway validate` before `flyway migrate`.
5. Run the RLS integration test against a disposable test database, not the shared development database if doing so would overwrite or conflict with development data.
6. Verify the runtime login is not a superuser, does not own tenant tables and cannot bypass RLS. Do not use the administrator URL as the app's `DATABASE_URL`.

Use the commands and security notes in `platform/database/README.md`. Never paste credentials into a terminal command that will be saved in shell history.

## 3. Add the API only after database setup

After bootstrap and migrations succeed, add a separate Render Web Service using the same repository and branch:

- Name: `gpc-platform-dev-api`
- Runtime: Node
- Region: Singapore
- Plan: Free
- Root Directory: `backend`
- Build Command: `npm install && npm run build`
- Start Command: `npm start`
- Health Check Path: `/health/ready`
- Auto-deploy: wait for CI checks to pass (or keep deploy manual during initial validation).

Configure these environment variables in the Render Dashboard:

| Variable | Value |
|---|---|
| `NODE_ENV` | `production` (the service is hosted, even though its data is development-only) |
| `HOST` | `0.0.0.0` |
| `DATABASE_URL` | Internal connection URL using the restricted `gpc_app_login` role; do not use the administrator URL |
| `DATABASE_SSL` | `false` for Render private-network database connections |
| `MFA_ENCRYPTION_KEY` | Generate a unique base64-encoded 32-byte secret |
| `EMAIL_OUTBOX_ENCRYPTION_KEY` | Generate a separate unique base64-encoded 32-byte secret |
| `AUTH_PUBLIC_BASE_URL` | `https://gospel-of-peace-community.onrender.com` only if that site is the intended browser origin for development auth flows |

Do not set `AWS_REGION` or `AUTH_EMAIL_FROM` until a development email provider/sender is intentionally configured. The API can be developed and tested without sending real email. Never reuse encryption keys between environments. Generate keys with a trusted local secret generator (for example `openssl rand -base64 32`) and enter them directly in Render's secret environment settings.

The static frontend is not automatically connected to this API. Keep it unchanged until API health, authentication, tenant resolution, CORS/origin rules and RLS have been verified. The API's health endpoints are not tenant routes; normal tenant requests still require a verified tenant hostname.

## 4. Email outbox and worker

Do not create a hosted worker in this free Blueprint. The current worker requires AWS SES configuration and polls the encrypted outbox. For development:

- Use mocked email delivery in automated tests.
- Keep real sender credentials out of the repository and chat.
- If exercising the outbox end-to-end, use a dedicated development SES identity/account and a locally run worker with the same development database URL and outbox encryption key. Do not use production credentials or real member addresses.
- A hosted worker can be added later after confirming current Render plan availability and costs.

## 5. Free-tier lifecycle and data safety

- Render Free PostgreSQL expires after 30 days; it is not a permanent development database.
- Free services may sleep, restart or have limited compute/storage. Expect cold starts and intermittent availability.
- Do not use this database as the only copy of any data you care about.
- Before expiry, export only synthetic data you need, then recreate the database and re-run the role bootstrap and all migrations.
- Keep production separate: new paid database, distinct credentials/keys, reviewed region and residency, backup/restore plan, SES sender/domain setup and operational monitoring.
- Do not migrate real church/member data into this development database.

## 6. Completion checklist

- [ ] Blueprint preview contains only the new free development database.
- [ ] Existing static site and root Blueprint remain untouched.
- [ ] Database is private and in Singapore.
- [ ] Runtime role is restricted and is not the administrator.
- [ ] Flyway validation and migrations complete successfully.
- [ ] RLS isolation tests pass on a disposable PostgreSQL instance.
- [ ] API is added only after the restricted database login is ready.
- [ ] Development secrets are unique and stored only in Render.
- [ ] No production/member-sensitive data or production email credentials are used.
