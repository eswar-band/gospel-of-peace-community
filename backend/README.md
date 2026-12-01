# Gospel of Peace API

Initial Node.js + TypeScript backend foundation. It is deliberately isolated in `backend/` so the existing static website and its current Render deployment remain unchanged.

## Stack

- Node.js 22+
- TypeScript
- Fastify 5
- PostgreSQL via `pg`
- Zod environment validation
- Vitest for tests

## Local setup

1. Install Node.js 22 or newer.
2. From this directory, install dependencies:

   ```bash
   npm install
   ```

3. Copy `.env.example` to `.env` and set `DATABASE_URL` to a local PostgreSQL connection. Use a development database and a least-privilege application account; do not use production credentials.
4. Start the API:

   ```bash
   npm run dev
   ```

The default address is `http://localhost:3001`.

## Commands

- `npm run dev` — development server with reload
- `npm run build` — compile TypeScript into `dist/`
- `npm start` — run compiled server
- `npm run typecheck` — TypeScript validation
- `npm test` — run automated tests

## Health endpoints

- `GET /health/live` — confirms the process is running; does not depend on PostgreSQL.
- `GET /health/ready` — runs a lightweight `SELECT 1`; returns HTTP 503 if the database is not configured or unavailable.

Health responses intentionally do not disclose database addresses, credentials, or error details.

## Configuration

See `.env.example`. In production, `DATABASE_URL` is required. Set `DATABASE_SSL=true` only when the database endpoint requires TLS with a certificate chain trusted by Node.js. Keep secrets in the hosting provider's secret/environment configuration, never in Git.

## Database and tenancy safety

The API does not yet expose tenant data or authentication endpoints. Tenant resolution, authenticated membership checks, transaction-local tenant context, and PostgreSQL RLS integration must be implemented before any tenant-owned data access is added. Never trust a client-supplied `tenant_id` as proof of access. Do not use a database owner or `BYPASSRLS` role for normal application traffic.

## Deployment boundary

This scaffold does not create or modify Render services, databases, domains, or environment variables. Deploy it as a separate Render Web Service only after staging configuration, database connectivity, migrations, and security checks are ready.
