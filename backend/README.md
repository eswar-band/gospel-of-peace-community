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

## Authentication foundation

The initial email/password endpoints are:

- `POST /auth/register` — creates a pending account and emails a verification link.
- `POST /auth/verify-email` — consumes a short-lived, single-use verification token.
- `POST /auth/login` — verifies an active, email-verified account and issues a server-managed session cookie.
- `POST /auth/logout` — revokes the current session and clears the cookie.
- `GET /auth/me` — returns the signed-in user's basic account details.
- `POST /auth/password/forgot` and `POST /auth/password/reset` — issue and consume single-use reset links; password reset revokes existing sessions.

Passwords are hashed with Argon2id. Session and action tokens are generated from cryptographically secure random bytes; only SHA-256 token hashes are stored. Session cookies are HttpOnly, SameSite=Lax, and Secure in production. Authentication routes have IP-based rate limiting. AWS SES is used through a provider adapter for verification and password-reset email.

Set `AWS_REGION`, `AUTH_EMAIL_FROM`, and `AUTH_PUBLIC_BASE_URL` in the backend environment. The SES sender/domain must be verified and production sending enabled in the selected AWS account/region. Use the AWS SDK default credential chain (for example, a narrowly scoped service role); do not commit access keys. `AUTH_PUBLIC_BASE_URL` must point to the web origin that will host the verification and reset pages.

Apply Flyway migrations through `V0002__authentication_tokens_and_runtime_grants.sql` before enabling these endpoints. The runtime role receives the identity/session/token privileges needed by the current authentication query path. Review these grants and deploy with a dedicated least-privilege database login; never use a table owner or BYPASSRLS role for normal API traffic.

This is the authentication primitive layer, not the completed authorization system. It does not yet establish tenant membership on each request, implement Super Admin MFA, provide the browser verification/reset pages, or configure SES in Render. Do not expose tenant-owned data or privileged admin routes until membership/role checks, tenant-aware RLS context, CSRF/origin policy, and security integration tests are implemented.
