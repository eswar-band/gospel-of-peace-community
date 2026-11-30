# ADR-001: Render as the hosting platform

- **Status:** Accepted
- **Date:** 2026-11-30
- **Decision owner:** Product owner
- **Scope:** Initial multi-tenant church platform

## Context

The platform needs to host a shared multi-tenant website, API, PostgreSQL database and uploaded media. The current church website is a static HTML/CSS/JavaScript application hosted on Render. The team has selected Render to keep the initial deployment and operations straightforward.

## Decision

Use Render as the primary application hosting platform.

| Concern | Initial choice |
|---|---|
| Public frontend | Render Static Site |
| API | Render Web Service running Node.js + TypeScript |
| Relational database | Render PostgreSQL |
| Async processing | Render Background Worker when required |
| Private service-to-service traffic | Render private network |
| Uploaded media | External S3-compatible object storage (initial preference: AWS S3) |
| Configuration and secrets | Render environment variables / secret files; no secrets in Git or browser code |
| Infrastructure definition | Render Blueprint (render.yaml) where practical |

Keep the API and PostgreSQL in the same Render region. Use the database's internal connection address from the API service. The API must bind to 0.0.0.0 and the Render-provided PORT.

## Tenant-domain and static-frontend considerations

A Render Static Site is delivered through a CDN and does not run request-time application logic. The browser therefore calls the shared API endpoint.

For public website requests, the API may use the browser's Origin header as a tenant-domain lookup hint only after validating that the exact normalized origin is registered and verified in tenant_domains. Configure CORS with an exact allowlist derived from verified tenant domains; do not use wildcard origins with credentials.

The Origin header is not an authentication factor and must never grant access. For authenticated operations, the API must independently validate the session, active tenant membership, permission and record ownership. Tenant IDs supplied by clients are never authorization evidence.

The static frontend's API base URL is public configuration. It may be supplied at build time or through a non-secret public runtime configuration file. No database URL, signing key, provider secret or other credential may be embedded in frontend assets.

## Storage and deployment safeguards

- Do not store uploaded user media on the web service's ephemeral filesystem.
- Use object storage for media; keep object keys and metadata in PostgreSQL.
- Do not use a Render persistent disk as the shared media store. Persistent disks are single-instance resources and constrain scaling and deploy behavior.
- Use separate Render environments and separate databases for staging and production before production data is introduced.
- Keep staging credentials isolated from production credentials.
- Enable and test database backups / point-in-time recovery appropriate to the selected Render Postgres plan.
- Apply database migrations as a controlled deployment step; take a backup before production schema changes.
- Add health checks, structured logs, error monitoring, rate limits and deployment rollback procedures before public production launch.

## Consequences

### Benefits

- Separate frontend, API and database services with independent deploys.
- CDN delivery for the static frontend.
- Private networking between Render services.
- A straightforward path from the existing static prototype to a tenant-aware backend.

### Trade-offs and constraints

- The static frontend cannot perform server-side tenant resolution or keep secrets; tenant resolution and all authorization remain in the API.
- Static-site configuration is delivered to browsers and must contain public values only.
- Object storage is an additional provider and must be secured independently.
- Render service plans, database capacity, region availability, backup retention and pricing must be checked in the Render dashboard before production sizing.

## Alternatives considered

- **AWS ECS Fargate + RDS + S3:** capable and flexible, but adds operational complexity for the initial release.
- **Hybrid Render frontend + AWS backend/database:** feasible, but introduces cross-provider networking and operational overhead without a current requirement.

## References

- https://render.com/docs/multi-service-architecture
- https://render.com/docs/web-services
- https://render.com/docs/static-sites
- https://render.com/docs/postgresql
- https://render.com/docs/configure-environment-variables
- https://render.com/docs/disks
