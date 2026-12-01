# ADR-008: Email delivery

- **Status:** Accepted
- **Date:** 2026-11-30
- **Decision owners:** Gospel of Peace Community platform product owner
- **Scope:** Shared multi-tenant church platform

## Context

The platform needs dependable email for account verification, password resets, security notifications and authorized communications with church members and administrators. Email is security-sensitive: delivery failures affect account access, while spoofing, tenant sender misconfiguration, abuse and cross-tenant template/data leakage can harm users and platform reputation. The system should avoid coupling business logic to one email vendor and should distinguish transactional messages from bulk campaigns.

## Decision

### Provider and integration boundary

1. Use **AWS Simple Email Service (SES)** as the preferred initial transactional email provider, subject to region, deliverability, privacy, contractual and provider-chain review.
2. Integrate through an internal email-provider adapter/interface. Application modules call the platform notification service, not the SES SDK directly. This keeps the provider replaceable without changing business workflows.
3. Keep provider credentials and configuration in the deployment secret manager/environment, never in browser code or the repository.
4. Use separate provider configuration/credentials and sending identities for staging and production.

### Initial scope

Support transactional messages for:
- Account email verification.
- Password reset and account-security notifications.
- Security alerts for privileged accounts and sessions.
- Tenant-authorized member and Church Admin notifications, such as relevant event or submission updates.

Do not build bulk newsletters, promotional campaigns, marketing automation or general-purpose mailing lists into the initial transactional email system. A future campaign product must have separate consent, unsubscribe, suppression, rate-limit and compliance requirements.

### Sending domains and tenant identity

- Verify platform sending domains and configure SPF, DKIM and DMARC with an appropriate alignment policy.
- Tenant-specific sender display names and sender addresses may be used only after the platform has verified and approved the sending domain/identity and configured the required DNS authentication.
- Do not allow a tenant to spoof another tenant, the platform, or an arbitrary third-party domain through a From or Reply-To field.
- Use centrally managed platform sender identities as the safe default. Tenant custom-domain sending can be enabled only after domain verification and deliverability/security checks.
- Resolve tenant context server-side. Select tenant branding, locale and templates from trusted tenant configuration; never accept arbitrary tenant IDs, template paths or sender identities from an untrusted request.
- Keep security-critical messages (verification, reset and platform security alerts) on centrally controlled templates and sender policies.

### Delivery reliability and abuse controls

- Enqueue email delivery so user-facing API requests do not depend on synchronous provider response.
- Use bounded retries with backoff for transient failures and idempotency/deduplication to avoid duplicate sends.
- Process delivery, bounce, complaint and suppression events through authenticated provider webhooks/events.
- Maintain suppression handling for hard bounces and complaints; do not repeatedly send to addresses that must be suppressed.
- Apply per-tenant and platform-wide rate limits, verification controls and abuse monitoring.
- Record message identifiers, category, tenant scope, timestamps and delivery state. Avoid logging message bodies, password-reset tokens, verification secrets or unnecessary personal data.
- Treat provider acceptance as accepted/queued, not proof that a person read or received the message. Expose operational delivery status without leaking provider internals or another tenant's data.

### Privacy, localization and operations

- Support English and Telugu templates using the platform's content-language and locale conventions. Security-critical wording must be reviewed; do not silently machine-translate.
- Minimize personal data in message bodies and links. Sensitive content should require authenticated access in the application rather than be embedded in email.
- Use short-lived, single-use verification and password-reset tokens; email delivery must not weaken the authentication decision or token lifecycle.
- Verify the selected SES region and all relevant processing locations, logs, event destinations and subprocessors against the India-first privacy/data-residency baseline before production onboarding. Do not claim India-only processing until the complete chain is verified.
- Define retention for message metadata and delivery events. Keep message content out of routine logs and analytics.
- Monitor queue depth, delivery failures, bounce/complaint rates and provider throttling; define alerts and operational runbooks.

## Consequences

### Positive

- Centralized transactional email behavior and consistent templates.
- Queueing and event processing improve reliability and observability.
- A provider adapter reduces vendor lock-in.
- Verified sender identities and tenant-aware controls reduce spoofing and cross-tenant leakage risks.

### Trade-offs

- DNS verification, event processing, queue workers and suppression handling add operational work.
- Deliverability depends on domain reputation, provider configuration and recipient systems; provider acceptance does not guarantee inbox placement.
- Tenant custom-domain sending requires additional verification and ongoing reputation safeguards.
- Bulk campaign functionality remains a separate future product decision.

## Implementation acceptance criteria

- Verification, password reset and security emails use centrally controlled, localized templates and short-lived single-use tokens.
- Tenant notifications cannot select another tenant's content, recipients or sender identity.
- Unverified or unauthorized From domains are rejected.
- SPF, DKIM and DMARC are configured and validated for production sending identities.
- Queue retries are bounded and idempotent; transient provider failures do not block core API requests.
- Bounce, complaint and suppression events are authenticated, processed and audited safely.
- Rate limits and abuse monitoring exist at both platform and tenant scope.
- Secrets and message tokens are absent from frontend bundles, repository files and routine logs.
- Staging and production identities/credentials are separated.
- Provider region and subprocessors are reviewed against ADR-006 before production use.

## Related decisions

- [ADR-002: Authentication](ADR-002-authentication.md)
- [ADR-005: Content languages](ADR-005-content-languages.md)
- [ADR-006: Privacy, data residency and compliance](ADR-006-privacy-data-residency-compliance.md)
- [ADR-001: Render hosting](ADR-001-render-hosting.md)


### Durable security-alert outbox

Account-lockout and Super Admin MFA-reset security alerts are persisted as AES-256-GCM-encrypted payloads in a PostgreSQL outbox using a dedicated 32-byte key separate from the MFA key. Workers claim pending or lease-expired rows with `FOR UPDATE SKIP LOCKED`, use bounded exponential retry delays, and move exhausted rows to a dead-letter state. Processing is at-least-once: provider acceptance followed by a worker crash before the database records success can cause a duplicate. Operators must monitor and review dead-letter rows. Encryption-key rotation requires a planned re-encryption of pending payloads.
