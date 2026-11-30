# ADR-012: PostgreSQL Schema and Migration Strategy

- **Status:** Accepted
- **Date:** 2026-11-30
- **Decision owners:** Product owner / platform architecture
- **Scope:** PostgreSQL schema design, versioning, migration execution and release safety for the shared multi-tenant platform

## Context

The platform will use Render PostgreSQL and a tenant-aware modular monolith. Its schema will contain global identity and platform data alongside tenant-owned content, memberships, events, submissions and configuration. PostgreSQL Row-Level Security (RLS), tenant-scoped relationships and server-side authorization are required defenses against cross-tenant access.

The current repository is a static website. No production backend schema or migration system exists yet. The logical table list in the platform blueprint is a design aid, not executable DDL.

## Decision

Adopt a **SQL-first, version-controlled migration strategy**. Keep database changes explicit and reviewable rather than allowing application startup or an ORM to silently mutate production schema.

### Migration files and ownership

- Store ordered Flyway SQL migration files under `platform/database/migrations/`, using `V<version>__<description>.sql` naming (for example, `V0001__platform_foundation.sql`).
- Each migration contains the SQL required for one coherent schema change. Include constraints, indexes, grants and associated RLS policies in the same migration where they form one security boundary.
- Applied migrations are immutable. Correct mistakes with a new forward migration; do not edit an already-applied migration or rely on automatic destructive rollback in production.
- Use **Flyway Community Edition** as the migration runner. Its schema history records applied versions and checksums, validates migration drift, and coordinates concurrent migration attempts. Pin an exact reviewed Flyway patch version in CI and deployment configuration; do not use floating production image tags.
- Provision the restricted `gpc_app_runtime` NOLOGIN group role separately through database administration before applying migrations. Keep the Flyway migration credential separate from the web application's runtime credential.
- Application startup must not automatically run schema migrations. Run migrations as an explicit, controlled deployment step using a dedicated migration credential.

### Schema design and tenant relationships

- Use PostgreSQL-native types, constraints, indexes and SQL features where they improve correctness or clarity.
- Use stable primary keys and explicit foreign keys. Tenant-owned tables carry a non-null `tenant_id`; use composite tenant-aware unique constraints and foreign keys where needed to prevent a row in one tenant from referencing another tenant's row.
- Index common access paths, including tenant scope plus lookup/sort keys, foreign keys, active/status fields and time-based queries. Validate index choices with realistic query plans rather than indexing every column.
- Separate global identity/platform records from tenant-owned records. A global user may have memberships in multiple tenants; tenant-specific profile, activity and submissions remain scoped to the relevant membership/tenant.
- Define data classification, retention and deletion behavior before adding sensitive data domains. Do not place child-care case files, patient records or financial operations into generic CMS tables.

### Row-Level Security and database roles

- Enable and force RLS on tenant-owned tables wherever supported by the access model; define explicit policies for permitted read/write operations. Missing tenant context must fail closed.
- Set tenant context transaction-locally on the server using a trusted database session setting after hostname resolution and membership authorization. Never accept a client-provided tenant identifier as trusted context.
- Use a restricted runtime database role that does not own protected tables, does not have `BYPASSRLS`, and has only required privileges. Use a separate migration/owner credential unavailable to the web application.
- Apply RLS policies and grants through migrations. Test behavior as the actual restricted runtime role, not only as a database owner or superuser.
- Prevent pooled-connection context leakage: set context inside each transaction and ensure it is cleared automatically at transaction end. Background jobs and webhook handlers must establish tenant context explicitly from trusted, validated event data.
- Global/platform operations require explicit platform authorization and a narrowly defined database access path; do not create a general-purpose bypass for convenience.

### Environments, CI and deployment

- Keep development, test, staging and production databases and credentials separate. Never use production personal data in ordinary development or CI; use synthetic or appropriately anonymized fixtures.
- CI must create a disposable PostgreSQL database, apply every migration from an empty database, validate checksums and schema state, and run unit/integration tests.
- Include automated tests for RLS policies, tenant-aware foreign keys, missing tenant context, cross-tenant reads/writes, role boundaries and pooled-connection reuse. Include migration upgrade tests from the previous supported schema state.
- Deploy backward-compatible changes using **expand and contract**: add nullable/new structures first, deploy code that can work with old and new forms, backfill in bounded batches, switch reads/writes, then remove obsolete structures in a later release after verification.
- Run migrations as a controlled pre-deploy/release step. Verify migration completion and application health before shifting traffic. Take/verify an appropriate backup or recovery point before high-risk production changes.
- Use bounded lock timeouts and statement timeouts; avoid long table rewrites or unbounded backfills during peak traffic. Use concurrent index creation where appropriate and supported by the migration runner's transaction behavior.
- Document operational recovery. Prefer a corrective forward migration for schema changes; restore from backup only under a reviewed recovery procedure when forward repair is not safe.
- Never make ad hoc production schema edits. Any emergency change must be captured immediately as a reviewed migration and reconciled with migration history.

## Consequences

### Benefits
- Database changes are reviewable, repeatable and traceable across environments.
- RLS policies, grants, constraints and application schema evolve together.
- Tenant isolation is tested as a first-class release requirement.
- Expand-and-contract releases reduce downtime and allow safe application/database version overlap.

### Trade-offs
- SQL migrations require disciplined review and database expertise.
- Migration execution, locking, checksum verification and recovery procedures must be implemented and operated.
- Exact Flyway patch version, deployment integration, and numeric operational timeouts remain implementation decisions.

## Acceptance criteria

1. A clean PostgreSQL database can be built entirely by applying the committed migrations in order.
2. Migration history and checksums detect drift or edits to applied migrations.
3. Concurrent deploys cannot execute migrations simultaneously.
4. The runtime application role cannot bypass RLS or alter schema.
5. Tenant-owned tables have tested tenant-aware constraints and explicit RLS policies.
6. Missing tenant context denies access; pooled connections cannot leak one tenant's context into another request.
7. CI tests migrations, RLS, cross-tenant isolation and supported upgrade paths using PostgreSQL.
8. Production schema changes use reviewed, observable, backward-compatible release steps with a documented recovery plan.

## Related decisions

- [Multi-tenant platform blueprint](../multi-tenant-platform-blueprint.md)
- [ADR-001: Render hosting](ADR-001-render-hosting.md)
- [ADR-002: Authentication](ADR-002-authentication.md)
- [ADR-006: Privacy, data residency and compliance](ADR-006-privacy-data-residency-compliance.md)
- [ADR-011: Member portal architecture](ADR-011-member-portal-architecture.md)
