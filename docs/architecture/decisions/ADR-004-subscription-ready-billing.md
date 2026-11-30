# ADR-004: Subscription-Ready Billing Foundation

- **Status:** Accepted
- **Date:** 2026-11-30
- **Decision owner:** Product owner
- **Scope:** Initial multi-tenant church-platform release

## Context

The platform will serve multiple independent churches. It should be possible to introduce paid plans and usage limits later without redesigning tenant provisioning or feature access. However, payment collection and a payment-provider integration should not delay the first platform release.

## Decision

Adopt a **subscription-ready architecture without collecting payments in the initial release**.

The initial platform will:

1. Define versioned subscription plans and their entitlements/limits.
2. Associate each tenant with a plan and an explicit subscription/access state.
3. Support Super Admin assignment and adjustment of a tenant's plan during the initial launch.
4. Enforce plan entitlements and quantitative limits in server-side application services, not only in the frontend.
5. Keep plan entitlements separate from the global feature registry and tenant feature enablement. A capability is usable only when it is released, enabled for the tenant, permitted by the tenant's plan, and authorized for the user.
6. Record plan assignments, changes, overrides and relevant usage events for auditability.
7. Design stable internal billing contracts so a payment provider, automated renewals and customer self-service can be added in a later decision.

The initial release will **not**:
- Collect subscription payments.
- Integrate a payment gateway.
- Automatically charge, renew or retry payments.
- Require churches to enter payment details.
- Present invoices or payment receipts as if payment collection were implemented.

A tenant may be marked as complimentary, trial, active or otherwise administratively enabled according to the initial access policy. The precise commercial plans, prices, trial duration, grace periods and payment provider remain future product decisions.

## Architectural implications

Potential logical records include:

- `subscription_plans`: stable plan key, version, status and entitlement/limit definition.
- `tenant_subscriptions`: tenant, plan version, lifecycle state, effective dates and administrative notes.
- `tenant_plan_overrides`: approved tenant-specific exceptions with reason, actor and expiry where appropriate.
- `usage_counters` or usage events: measured quantities such as media storage, member count or monthly usage, with aggregation appropriate to each limit.

These are logical concepts, not a finalized executable schema. Define precise limits and reset windows before implementing metering. Do not treat a client-reported usage value as authoritative.

Plan checks must be performed server-side and fail safely when subscription state or entitlement data is missing or invalid. Super Admin overrides must be permission-checked and audited. Do not expose another tenant's subscription or usage information to Church Admins.

## Consequences

### Benefits

- Avoids delaying the initial platform with payment-provider complexity.
- Makes future plan-based feature access and quotas possible.
- Allows early onboarding under complimentary or manually assigned plans.
- Separates commercial entitlements from feature release and user authorization.

### Trade-offs

- Initial plan assignment and access-state administration are manual.
- Payment collection, invoicing, renewal automation and payment reconciliation remain out of scope.
- The product owner must define actual plans, limits, pricing and billing policies before monetization.

## Acceptance criteria for the initial billing foundation

- A tenant can be associated with a versioned plan and administrative access state.
- Backend services can evaluate plan entitlements and quantitative limits.
- Plan entitlement checks cannot be bypassed by changing browser state or calling APIs directly.
- Super Admin plan changes and overrides are audited.
- No payment is collected and no payment integration is represented as active.

## Future decision

Before enabling paid subscriptions, record a separate decision covering payment provider, currencies, taxes, invoices, refunds, failed-payment handling, grace periods, cancellations, renewals, data retention and applicable legal requirements.
