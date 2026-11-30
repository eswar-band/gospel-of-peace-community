# ADR-002: Initial authentication approach

- **Status:** Accepted
- **Date:** 2026-11-30
- **Scope:** Initial multi-tenant church platform

## Context

The platform has three user-facing roles: Super Admin, Church Admin and Member. Authentication must support secure account lifecycle management while keeping tenant authorization in the shared backend.

## Decision

Use built-in email/password authentication for the initial release, implemented with established, maintained security libraries rather than custom cryptographic or session primitives.

The initial capabilities are:
- Email/password sign-in.
- Email verification before account activation or other sensitive actions, according to the account lifecycle policy.
- Secure password-reset flow using short-lived, single-use tokens.
- Server-managed sessions with opaque, unpredictable session identifiers.
- Cookies marked HttpOnly, Secure in production and an appropriate SameSite policy.
- Session rotation after authentication and privilege changes; revocation on logout, password reset and account suspension.
- Mandatory MFA for Super Admin accounts before platform-administration access.
- Rate limiting, abuse monitoring and generic authentication error messages.
- Password hashing with a modern password-hashing algorithm and parameters maintained through a vetted library.
- Audit events for privileged authentication and account-security actions.

## Authorization boundary

Authentication establishes the user's identity; it does not establish tenant access.

For every tenant-scoped request, the API must resolve the tenant from the verified host/domain context, validate active membership, check the required permission and verify record ownership. A client-supplied tenant identifier never grants access. Super Admin platform operations use a separate explicit authorization path and are audited.

The three user-facing roles remain unchanged. Internal permissions remain granular and server-enforced.

## Future compatibility

Design the user identity and session boundaries so that an external identity provider can be added later. Do not couple tenant membership or application permissions to a specific authentication vendor.

## Consequences

- The initial release retains control over account lifecycle and tenant membership.
- The team is responsible for securely integrating email delivery, MFA and session management.
- Security review and automated tests for session fixation, CSRF, brute force, reset-token replay, MFA bypass and tenant authorization are release requirements.

## Out of scope

Social login, enterprise SSO and external identity-provider federation are not required for the first release.
