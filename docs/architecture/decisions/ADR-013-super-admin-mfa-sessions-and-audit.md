# ADR-013: Super Admin MFA, session hardening and audit immutability

- Status: Accepted
- Date: 2026-12-01

## Context

Platform-level administration has a higher impact than tenant-scoped activity. A password-only Super Admin session is insufficient, sessions need both absolute and idle expiry, and audit records must not be mutable by the application runtime role.

## Decision

1. Require TOTP MFA for Super Admin platform authorization. A Super Admin without an enrolled factor may sign in only to complete enrollment; platform authorization remains denied until enrollment is confirmed and the user signs in again with MFA.
2. Encrypt TOTP secrets using AES-256-GCM with a dedicated base64-encoded 32-byte `MFA_ENCRYPTION_KEY` supplied as a managed secret. Never commit the key. Store recovery codes only as SHA-256 hashes and consume them atomically once.
3. Require a current TOTP or unused recovery code at Super Admin login. Persist the last accepted TOTP time-step and atomically accept only a strictly greater counter, preventing replay and concurrent reuse. The enrollment confirmation code also initializes this counter. Bind the successful MFA timestamp to the newly issued session. Require MFA proof from the previous ten minutes before re-enrollment can replace an existing factor.
4. Give sessions a seven-day absolute lifetime and a 30-minute sliding idle lifetime. Rotate the browser's current session on successful login, and revoke all active sessions after password reset.
5. Apply a bounded account-level login lockout after five failed password or Super Admin MFA attempts within 15 minutes. Lock sign-in for 15 minutes, reset counters after successful authentication, and send a best-effort security alert email when SES is configured. Keep public failure responses generic. This is supplementary to IP-based rate limiting, not a replacement.
6. Make audit records append-only for the application runtime role. A database trigger rejects UPDATE/DELETE, and runtime grants exclude UPDATE/DELETE/TRUNCATE. Permit platform audit inserts only when the actor has the `super_admin` platform role.
7. Provide reusable tenant and platform audit writers. Sensitive route handlers must write audit events without credentials, session tokens, MFA secrets, recovery codes or unnecessary personal data. 
8. Allow a different, active Super Admin with MFA proof from the previous ten minutes to reset an enrolled Super Admin's MFA. Reject self-reset and non-Super-Admin targets. In one database statement, disable the target factor, invalidate unused recovery codes, revoke all active target sessions, and append a platform audit event. After commit, send a best-effort email notification to the affected administrator; log delivery failures. Require the target to authenticate again and enroll a new factor before platform authorization is restored.
9. If no eligible Super Admin can authenticate, use a separately governed, dual-control operator break-glass process through managed provider/database access. Verify the request out of band, preserve provider logs, perform only the minimum targeted factor/code/session changes, append an immutable incident-linked audit event, notify the affected administrator through an alternate verified channel, and independently review closure. Never expose an unauthenticated public reset endpoint or use the runtime database role for break-glass access.

## Consequences

- The API requires `MFA_ENCRYPTION_KEY` in production.
- First-time MFA enrollment requires a subsequent login with TOTP before platform authorization.
- Re-enrollment requires a recent MFA-authenticated session; old recovery codes are invalidated when re-enrollment starts.
- The administrative MFA reset endpoint is a controlled recovery path, not a break-glass process. Its security notification is queued in the encrypted email outbox and retried by the dedicated worker; exhausted deliveries are dead-lettered for operator review. Delivery is at-least-once, so a rare duplicate is possible if the worker crashes after provider acceptance but before recording success. The documented emergency procedure requires dual control and out-of-band verification; it must be rehearsed and approved before production. Alert delivery retries and broader alert coverage, key rotation, complete event coverage, and end-to-end browser flows remain explicit follow-up work.
- These controls are a foundation and do not constitute a security or regulatory compliance certification.

## Implementation

- `platform/database/migrations/V0003__super_admin_mfa_audit_and_session_hardening.sql`
- `platform/database/migrations/V0004__platform_audit_insert_policy.sql`
- `platform/database/migrations/V0005__session_mfa_verification_timestamp.sql`
- `platform/database/migrations/V0006__totp_replay_prevention.sql`
- `platform/database/migrations/V0007__account_login_lockout.sql`
- `platform/database/migrations/V0008__encrypted_email_outbox.sql`
- `backend/src/auth/totp.ts`
- `backend/src/auth/mfa-routes.ts`
- `backend/src/auth/audit.ts`
- `backend/src/auth/routes.ts`
- `backend/src/auth/email-outbox.ts`
- `backend/src/worker/email-outbox-worker.ts`
- `backend/src/auth/tenant-authorization.ts`
