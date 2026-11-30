# ADR-011: Member Portal Architecture

- **Status:** Accepted
- **Date:** 2026-11-30
- **Decision owners:** Product owner / platform architecture
- **Scope:** Initial member registration, authentication and self-service portal

## Context

The shared platform serves multiple independent churches. A person may participate in more than one church, while each church controls its own membership and member-facing services. The platform must provide a consistent member experience without allowing identity, membership, profile or submission data to leak across tenants.

## Decision

Build one shared, responsive, tenant-aware member portal as part of the shared web application. Reuse the platform's built-in email/password identity, server-managed sessions, tenant resolver, notification inbox and common design system. The portal presents only the functions enabled by the tenant and authorized for the signed-in member.

### Identity and membership

- Keep a global user identity separate from each church's tenant membership.
- A single verified email identity may hold memberships in multiple tenants; each membership is independently created, approved, suspended and removed.
- Resolve the tenant from its verified active hostname. Never accept a browser-supplied tenant ID as proof of membership or access.
- Provide tenant-configurable registration modes: invitation-only or member application/registration. The safe initial default is application requiring Church Admin approval before membership becomes active.
- Registration creates or verifies the global identity as appropriate and creates a pending membership request for the resolved tenant; it does not grant access to protected member functions until the membership is approved.
- Existing users joining another church must explicitly request or accept that tenant membership; do not silently share one church's membership with another.
- Never permit public self-registration to grant Church Admin or Super Admin privileges. Role assignment is controlled by authorized server-side administration.
- Account recovery and email verification operate on the global identity; membership status and tenant permissions remain independently enforced.

### Member portal capabilities

Initial shared capabilities may include:
- View and update permitted personal profile fields.
- View published public content and authorized member-only content.
- View upcoming events and manage the member's own event registrations where enabled.
- Submit prayer requests through the tenant's configured privacy workflow and view only submissions the member is authorized to see.
- Submit volunteer-interest forms and other explicitly enabled member forms.
- View the member's own submission and registration history where supported.
- Read and manage the in-app notification inbox and allowed notification preferences.
- Manage account security actions such as password changes and session sign-out.

Tenant configuration and feature entitlements determine availability. A disabled feature must remain inaccessible through direct API calls even if a client constructs the URL.

### Profile and privacy boundaries

- Collect only profile fields needed for an identified purpose; make optional fields explicit.
- Separate global account/security attributes from tenant-specific membership attributes and preferences.
- Members may update only fields allowed by policy. Sensitive membership status, role, approval, consent and moderation fields are server-controlled.
- Church Admin access to member information is tenant-scoped and permission-limited.
- A member's activity, registrations, prayer requests and submissions in one church are not automatically visible to another church where the same person has a membership.
- Prayer requests and other sensitive submissions require separate access rules; do not expose their contents in email previews, ordinary notifications, public pages or analytics.
- Define retention, export, correction and deletion behavior for account and tenant membership data before production onboarding, including the consequences of deleting a global identity with multiple memberships.

### Experience and navigation

- Use one member portal codebase and shared components across tenants, branded by the active tenant's theme and identity.
- Clearly display the active church context where a user belongs to multiple churches. Any tenant switch must be an explicit user action and each request must independently validate the selected membership.
- Keep public website browsing available without an account wherever content is public.
- Support English and Telugu, responsive layouts, keyboard navigation and screen-reader accessibility.
- Use the shared in-app notification inbox as the primary notification experience; email is limited to approved important alerts under ADR-008 and ADR-009.

## Security and authorization requirements

- Authenticate with the platform's established email/password flow and secure server-managed sessions.
- Enforce active tenant membership, permissions, record ownership and feature enablement on every protected request.
- Scope all tenant-owned records by server-resolved tenant context and PostgreSQL RLS.
- Protect profile updates against mass assignment; accept only explicitly permitted fields.
- Apply rate limits and abuse controls to registration, verification, login, password reset and member submissions.
- Record membership approval, suspension, role changes and sensitive administrative access in audit logs.
- Do not reveal whether an email belongs to another tenant or disclose another tenant's membership.
- Use CSRF protections appropriate to cookie-based sessions and validate request origins as a supplementary control, never as authentication.
- Apply data classification, consent, retention and deletion policies, especially for prayer and other sensitive submissions.

## Proposed API boundary

These are design proposals, not implemented endpoints:
- `GET /api/v1/member/profile`
- `PATCH /api/v1/member/profile`
- `GET /api/v1/member/memberships`
- `POST /api/v1/member/membership-requests`
- `GET /api/v1/member/events`
- `POST /api/v1/member/events/:eventId/registrations`
- `GET /api/v1/member/notifications`
- `PATCH /api/v1/member/notifications/:notificationId`
- Tenant-specific submission endpoints for enabled prayer and volunteer workflows.

The server derives the tenant context from the verified host and validates the authenticated user's active membership for that tenant. Do not trust client-supplied ownership, role, approval status or tenant identifiers.

## Acceptance criteria

1. Public pages remain accessible without member authentication where intended.
2. A new registration is associated only with the tenant resolved from the verified host.
3. Pending membership cannot access protected member resources before approval.
4. A user with multiple memberships sees and accesses only the explicitly active, authorized tenant context.
5. A member cannot read, change, enumerate or export another member's private records.
6. A member cannot access another tenant's records or submissions, including by direct API calls or guessed identifiers.
7. Profile updates cannot alter roles, membership status, approval, consent or other server-controlled fields.
8. Disabled tenant features cannot be accessed through direct requests.
9. Sensitive submissions are excluded from public responses, notification previews, email and ordinary logs.
10. Registration, account recovery, membership lifecycle and tenant-isolation tests pass; English/Telugu, accessibility and responsive checks pass.

## Consequences

- Global identity can be reused while each church retains control over its own membership.
- Tenant-specific registration policy supports both invitation-led and application-based onboarding.
- Approval by default reduces accidental access to member-only resources.
- The portal can grow by adding tenant-enabled modules without duplicating the application or creating additional user-facing roles.
- Privacy, retention and cross-tenant isolation must be designed into each member feature rather than added after launch.

## Related decisions

- [Multi-tenant platform blueprint](../multi-tenant-platform-blueprint.md)
- [ADR-002: Authentication](ADR-002-authentication.md)
- [ADR-009: Notifications](ADR-009-notifications.md)
- [ADR-010: Admin dashboard architecture](ADR-010-admin-dashboard-architecture.md)
