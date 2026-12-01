# Gospel of Peace API

Initial Node.js + TypeScript backend foundation. It is isolated in `backend/` so the existing static website and Render deployment remain unchanged.

## Stack and commands

- Node.js 22+, TypeScript, Fastify 5, PostgreSQL (`pg`), Zod, Vitest.
- `npm install`, `npm run dev`, `npm run typecheck`, `npm run build`, `npm test`.

## Health and tenant routing

- `GET /health/live` is process-only; `GET /health/ready` checks PostgreSQL.
- Tenant identity is resolved only from the normalized direct `Host` header against verified, active `tenant_domains` and active `tenants`. Forwarded-host and client tenant-ID headers are ignored.
- The resolved tenant is attached as `request.tenant`. Do not trust client-supplied tenant IDs.

## Authentication and authorization

- `POST /auth/register`, `POST /auth/verify-email`, `POST /auth/login`, `POST /auth/logout`, `GET /auth/me`, `POST /auth/password/forgot`, and `POST /auth/password/reset`.
- Passwords use Argon2id. Session/action tokens are cryptographically random; only token hashes are stored. Session cookies are HttpOnly, SameSite=Lax, and Secure in production.
- `POST /auth/logout` requires an exact Origin match to the configured `AUTH_PUBLIC_BASE_URL` origin. Reuse this strict-origin pattern for future cookie-authenticated state-changing routes; do not treat Origin as identity or authorization.
- `GET /tenant/context` demonstrates tenant-scoped authorization. It resolves the session, opens a database transaction, sets the validated tenant using transaction-local `set_config('app.tenant_id', $1, true)`, and checks an active membership under RLS. A global `super_admin` platform role is checked separately; otherwise only active `church_admin` or `member` membership in the resolved tenant is accepted.
- The transaction is always committed/rolled back and its client released. Transaction-local tenant context cannot leak through the connection pool.
- Reuse `resolveTenantAuthorization` in protected tenant routes. For any tenant-owned SQL, pass the operation as its `withinTenantTransaction` callback; the callback runs before commit while the transaction-local RLS context is still active. Do not perform tenant-owned queries after the helper returns. Apply action-specific role/permission checks inside the callback as well.

## Configuration

Set `DATABASE_URL`, `DATABASE_SSL`, `AWS_REGION`, `AUTH_EMAIL_FROM`, and `AUTH_PUBLIC_BASE_URL` as appropriate. SES sender/domain verification and production access are separate AWS setup tasks. Use service-role credentials, never committed access keys.

Apply Flyway migrations through `V0002__authentication_tokens_and_runtime_grants.sql`. The API requires a least-privilege login that is a member of `gpc_app_runtime`, not a table owner or BYPASSRLS role.

## Security boundaries still outstanding

This is not a production-ready identity or authorization system. Remaining work includes CSRF protection on every future cookie-authenticated mutation, session rotation and idle expiry, resend-verification and durable email outbox/retries, Super Admin MFA, comprehensive audit events, browser verification/reset pages, security review, and integration tests against a real PostgreSQL role. The current origin check covers logout only. No Render resources, database, secrets, or deployment have been created or changed by this code work.
