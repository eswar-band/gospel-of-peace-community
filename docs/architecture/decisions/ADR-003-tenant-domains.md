# ADR-003: Tenant domain strategy

- **Status:** Accepted
- **Date:** 2026-11-30
- **Scope:** Tenant website addressing and domain lifecycle

## Context

Each church tenant needs a distinct public website identity while sharing one application and backend. The platform must support simple onboarding as well as churches that already own a domain.

## Decision

Support both platform-provided subdomains and tenant-owned custom domains.

### Platform subdomains

- Provide a platform subdomain for each tenant, such as `churchname.platform-domain.com`.
- Create and map the hostname during tenant onboarding.
- Use the platform-managed DNS and TLS lifecycle.

### Custom domains

- Allow a tenant to connect a domain it owns, such as `www.churchname.org`.
- Require domain ownership verification before activation.
- Provide clear DNS instructions and track verification and TLS provisioning states.
- Permit a tenant to designate one canonical public hostname and configure redirects from other verified hostnames where supported.
- Do not activate a hostname that is already assigned to another tenant.

## Security and tenant resolution

- Normalize hostnames before lookup and enforce uniqueness on the normalized hostname.
- Resolve a request to a tenant only through an active, verified `tenant_domains` record.
- Reject unknown, pending, failed-verification, suspended or inactive domain mappings.
- Never accept a browser-supplied `tenant_id` as proof of tenant identity or authorization.
- Use the verified hostname to establish request tenant context; still require session authentication, membership and permission checks for protected operations.
- Treat `Origin` as a CORS/domain lookup hint only, never as authentication.
- Audit domain creation, verification, activation, canonical-domain changes and removal.

## Consequences

- Churches can launch quickly on a platform subdomain and connect a custom domain later.
- Domain verification, TLS provisioning, renewal, canonical redirects and offboarding become platform responsibilities.
- The domain lifecycle must be represented explicitly in the data model and admin workflows.

## Initial data model fields

The `tenant_domains` model should include at least tenant reference, normalized hostname, domain type, primary/canonical flag, verification status, verification token/reference, TLS status, created/verified/activated timestamps and audit metadata. Secrets or verification tokens must not be exposed in public APIs or logs.

## Out of scope

Purchasing domains on behalf of churches and automated domain registrar integrations are not required for the initial release.
