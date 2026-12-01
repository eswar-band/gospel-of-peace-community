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
- Passwords use Argon2id. Session/action tokens are cryptographically random; only token hashes are stored. Session cookies are HttpOnly, SameSite=Lax, and Secure in production. Sessions have a seven-day absolute expiry and a 30-minute sliding idle expiry; password reset revokes all active sessions. Each successful login creates a fresh session token and revokes the prior browser session cookie if present.
- Every `POST /auth/*` route requires a trusted `Origin`: either the configured `AUTH_PUBLIC_BASE_URL` origin or the resolved tenant hostname over HTTPS. Reuse this strict-origin pattern for future cookie-authenticated state-changing routes; do not treat Origin as identity or authorization.
- Super Admins must enroll TOTP MFA before platform authorization is granted. `POST /auth/platform/super-admins/:userId/mfa/reset` allows a different Super Admin with MFA verified in the previous ten minutes to reset an enrolled Super Admin's factor. The reset is limited to active Super Admin accounts, rejects self-reset, invalidates unused recovery codes, revokes all active target sessions, and writes an audit event in the same database statement. The target must sign in again and enroll a new factor before platform access is restored. `POST /auth/mfa/totp/enroll` returns a one-time setup secret/otpauth URI; `POST /auth/mfa/totp/confirm` enables it and returns one-time recovery codes; `GET /auth/mfa/status` reports enrollment status. Super Admin login requires a current TOTP code or unused recovery code after enrollment. Secrets are encrypted with AES-256-GCM using `MFA_ENCRYPTION_KEY`; recovery codes are stored only as SHA-256 hashes. Each accepted TOTP time-step is recorded atomically, so the same six-digit code cannot be replayed or accepted by concurrent login attempts. Five failed password/MFA attempts in a 15-minute window trigger a 15-minute account lockout; successful sign-in clears the counter. When SES is configured, a lockout triggers a security alert email. The response remains generic and the lockout is bounded to reduce account-enumeration and denial-of-service exposure. Generate a base64 32-byte key (for example `openssl rand -base64 32`) and inject it as a Render secret; never commit it. Accounts without MFA can sign in only to complete enrollment and are denied platform authorization until enabled.
- `GET /tenant/context` demonstrates tenant-scoped authorization. It resolves the session, opens a database transaction, sets the validated tenant using transaction-local `set_config('app.tenant_id', $1, true)`, and checks an active membership under RLS. A global `super_admin` platform role is checked separately; otherwise only active `church_admin` or `member` membership in the resolved tenant is accepted.
- The transaction is always committed/rolled back and its client released. Transaction-local tenant context cannot leak through the connection pool.
- Reuse `resolveTenantAuthorization` in protected tenant routes. For any tenant-owned SQL, pass the operation as its `withinTenantTransaction` callback; the callback runs before commit while the transaction-local RLS context is still active. Do not perform tenant-owned queries after the helper returns. Apply action-specific role/permission checks inside the callback as well.

## Configuration

Set `DATABASE_URL`, `DATABASE_SSL`, `AWS_REGION`, `AUTH_EMAIL_FROM`, `AUTH_PUBLIC_BASE_URL`, `MFA_ENCRYPTION_KEY`, and a separate `EMAIL_OUTBOX_ENCRYPTION_KEY`. Production startup validates that both encryption keys decode to exactly 32 bytes. Generate each independently with `openssl rand -base64 32`; do not reuse the MFA key for queued email payloads. Rotate it through a planned migration/re-encryption procedure; changing it directly will make existing MFA secrets unreadable. SES sender/domain verification and production access are separate AWS setup tasks. Use service-role credentials, never committed access keys.

Apply Flyway migrations through `V0008__encrypted_email_outbox.sql` in order. The API requires a least-privilege login that is a member of `gpc_app_runtime`, not a table owner or BYPASSRLS role.

## Security boundaries still outstanding

This is a security foundation, not a production security certification. Security alerts for account lockout and Super Admin MFA reset are encrypted before being persisted in the PostgreSQL email outbox. A separate worker claims rows safely across concurrent instances, retries transient failures with bounded exponential backoff, and moves repeatedly failing messages to a dead-letter state for operator review. Delivery remains at-least-once: a process crash after SES accepts a message but before the database records success can result in a duplicate email. The outbox requires a separate base64 32-byte EMAIL_OUTBOX_ENCRYPTION_KEY, distinct from the MFA key. If no Super Admin can authenticate, use the separately governed emergency procedure below; there is deliberately no unauthenticated HTTP reset endpoint. Remaining engineering work includes durable alert outbox/retries, broader alert coverage, key rotation procedures, browser verification/reset pages, full audit coverage for every future administrative mutation, and integration tests against a real PostgreSQL role. Audit rows are append-only for the runtime role, protected by a database mutation-rejection trigger, and support constrained platform audit inserts by Super Admin actors. The audit writer must be called by each sensitive handler; current event coverage includes MFA enrollment, activation, Super Admin MFA login, and administrative MFA resets. No Render resources, database, secrets, or deployment have been created or changed by this code work.


## Emergency Super Admin MFA recovery (operator runbook)

This is a break-glass operational procedure for the exceptional case where no eligible Super Admin can complete the normal, audited reset flow. It is not an API endpoint and must never be implemented as an unauthenticated public reset route.

1. Open a security incident and record the reason, affected account, UTC timestamps, incident/ticket ID, and the identity of the requesting administrator. Verify the request using a previously established out-of-band contact method; do not rely solely on the affected mailbox or the requester's current session.
2. Require two authorized human operators (dual control). One operator performs the approved database/provider operation; the second independently verifies the target account and reviews the exact SQL/changes before execution. If dual control is unavailable, pause and escalate to the designated platform owner rather than bypassing it.
3. Use the managed database/provider break-glass access path with time-limited, individually attributable credentials. Never expose database credentials in chat, tickets, source control, or application logs. Do not change roles or grant broad privileges to the runtime database role.
4. In a controlled database transaction, verify the target is the intended active Super Admin; disable only that user's MFA factor, invalidate all unused recovery codes, and revoke all active sessions. Record an immutable platform audit event with the incident ID, operator identities, approval reference, and reason. Preserve database/provider audit logs. Do not delete audit history or reset passwords as an unreviewed side effect.
5. Commit only after the second operator has checked the target and affected-row counts. If any check differs from the approved plan, roll back and escalate.
6. Notify the affected administrator through a verified alternate channel and email (when delivery is available), explain that all sessions were revoked, and require a fresh sign-in and MFA enrollment. Verify the administrator regains access only after a new MFA-authenticated session.
7. Close the incident only after a separate reviewer confirms the audit record, provider logs, notification, and account recovery. Revoke temporary credentials and document any follow-up actions.

The exact SQL must be prepared and reviewed against the deployed migration version before an incident; this runbook intentionally does not provide a copy-paste bypass command. A break-glass event is not a substitute for maintaining at least two independently enrolled Super Admins. Review this procedure with the organization's security owner and legal/compliance advisers before production use.


## Email outbox worker

Apply migration V0008 before enabling durable security-alert delivery. Configure a separate `EMAIL_OUTBOX_ENCRYPTION_KEY` generated with `openssl rand -base64 32`; keep it in the API and worker secret stores, back it up securely, and do not rotate it without a decrypt/re-encrypt procedure for queued rows. Run a separate Render Background Worker with working directory `backend`, build command `npm install && npm run build`, and start command `npm run worker:email`. Give it the same restricted runtime database login, AWS region, verified sender, and outbox encryption key as the API. The worker polls continuously, claims rows using `FOR UPDATE SKIP LOCKED`, and retries with exponential backoff (15 seconds up to one hour), with eight total attempts before dead-lettering. Review dead-letter rows and requeue only after resolving the cause; never print decrypted payloads or raw provider errors in logs. The API only enqueues the two security-alert categories; verification/password-reset delivery remains on the existing immediate path until separately migrated. Delivery is at-least-once, not exactly-once.
