# ADR-010: Shared role-aware admin application

- **Status:** Accepted
- **Date:** 2026-11-30
- **Decision owners:** Product owner / platform architecture
- **Scope:** Initial Super Admin and Church Admin dashboard experience

## Context

The platform has three user-facing roles: Super Admin, Church Admin and Member. Super Admin operates the shared platform across tenants, while each Church Admin manages only their own church. Separate independently maintained admin applications would duplicate UI and operational logic; a single undifferentiated dashboard would make the distinct responsibilities and tenant boundaries unclear.

## Decision

Build **one shared admin application and codebase** with distinct, role-aware Super Admin and Church Admin experiences. Reuse the design system, application shell primitives and common components, while presenting separate navigation, dashboards, workflows and capabilities according to the authenticated user's permissions.

The initial admin experience may be delivered within the same frontend application/deployment as other web experiences. Separate deployments are not required for the first release.

### Super Admin experience

Provide platform-level capabilities for authorized users, including:
- Tenant lifecycle and tenant-level operational overview.
- Domain verification and canonical-domain management.
- Global theme, design package and page-template registry.
- Feature catalogue, releases and tenant feature enablement.
- Subscription plans, tenant assignments and entitlement oversight.
- Page, feature, design and integration request review.
- Platform audit and operational views.

Cross-tenant access must be explicit, purpose-limited and audited. A tenant support view must never silently impersonate a Church Admin or Member. If support-as-tenant is introduced, it requires a separately authorized, reason-recorded, time-limited and fully audited mechanism.

### Church Admin experience

Bind the Church Admin experience to the tenant resolved by the verified hostname and the user's active, authorized membership. Provide only tenant-scoped capabilities, including:
- Church profile and existing page content management.
- Members and permitted submissions.
- Events, media, gallery, testimonies and publications.
- Enabled initiative information pages.
- Prayer requests and other permitted workflows, subject to their privacy policies.
- Notifications and tenant settings within the granted permission set.
- Submission and tracking of page, feature, design and integration requests.

Church Admins cannot switch to another tenant, access platform-wide controls or view another tenant's records.

### Shared application foundations

Reuse common components for navigation primitives, forms, tables, filters, pagination, notifications, media selection/upload, validation, confirmation patterns, localization and accessibility. Support the approved English and Telugu language baseline and responsive layouts.

The browser may adapt navigation and presentation to the role, but **the backend remains authoritative**. Every route, API operation, record and export must enforce server-side authentication, platform/tenant scope, granular permissions and record ownership. Hiding a menu item or button is not an authorization control.

Use the existing server-managed authentication/session and tenant-resolution foundations. Proposed route groupings are `/platform` for Super Admin and `/admin` for Church Admin; exact URL routing can be finalized during implementation without changing the security boundary.

## Security and audit requirements

- Require MFA and strong session controls for Super Admin.
- Enforce role and permission checks on every server request, including direct API calls.
- Derive Church Admin tenant context server-side; never trust a browser-supplied tenant identifier.
- Deny cross-tenant access by default and fail closed when tenant context is missing or stale.
- Audit privileged platform changes, cross-tenant access, support sessions, sensitive record views and exports.
- Do not expose secrets or restricted personal data in client bundles, notifications, logs or audit metadata.
- Apply the relevant privacy restrictions to prayer, child, healthcare and other sensitive records.

## Acceptance criteria

1. Super Admin and Church Admin receive distinct navigation and dashboards from the same application codebase.
2. Directly calling a hidden or unauthorized route/API is denied by the server.
3. A Church Admin cannot read, change, enumerate, export or retrieve media belonging to another tenant.
4. Tenant context is resolved and validated on each request; stale or missing context fails closed.
5. Super Admin cross-tenant actions require explicit authority and generate audit events.
6. Any future support-as-tenant workflow is reasoned, time-limited and auditable, with no implicit impersonation.
7. Permission changes take effect server-side without relying on a browser refresh or hidden controls.
8. Both experiences pass responsive, keyboard, screen-reader and English/Telugu localization checks.

## Consequences

- A single admin codebase reduces duplicated UI and maintenance effort.
- Shared components promote consistent accessibility, localization and interaction patterns.
- Distinct role experiences keep platform operations separate from church administration.
- Server-side authorization and tenant-isolation tests are mandatory; the shared UI does not weaken the security boundary.
- More granular admin modules can be added without introducing additional user-facing roles.

## Related decisions

- [Multi-tenant platform blueprint](../multi-tenant-platform-blueprint.md)
- [ADR-002: Authentication](ADR-002-authentication.md)
- [ADR-003: Tenant domains](ADR-003-tenant-domains.md)
- [ADR-009: Notifications](ADR-009-notifications.md)
