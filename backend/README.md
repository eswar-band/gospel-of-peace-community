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

## Tenant resolution foundation

When PostgreSQL is configured, the API resolves the direct HTTP `Host` header against `tenant_domains` and joins the matching record to `tenants`. A tenant is resolved only when the domain is verified and active and the tenant itself is active. Hostnames are normalized (case, optional port, trailing dot and IDN ASCII conversion); malformed hosts, IP addresses, single-label hosts, unknown domains, and ambiguous lookup results fail closed.

The resolver deliberately ignores `X-Forwarded-Host`, `X-Tenant-ID`, query parameters, and request-body tenant identifiers. If a trusted reverse-proxy design is introduced later, forwarded-host handling must be explicitly configured and reviewed rather than enabled by default.

The resolved context is available as `request.tenant`. Every tenant-scoped route must include the exported `requireTenant` pre-handler. Health routes remain available without a tenant. This guard establishes hostname-to-tenant resolution only; it does not authenticate users, verify tenant membership, authorize actions, or set PostgreSQL transaction-local RLS context. Do not expose tenant-owned data until those controls are implemented together.

## Database and tenancy safety

Never trust a client-supplied `tenant_id` as proof of access. Authenticated membership checks, transaction-local tenant context, and PostgreSQL RLS integration must be implemented before tenant-owned data access is added. Do not use a database owner or `BYPASSRLS` role for normal application traffic.

## Deployment boundary

This scaffold does not create or modify Render services, databases, domains, or environment variables. Deploy it as a separate Render Web Service only after staging configuration, database connectivity, migrations, and security checks are ready.
