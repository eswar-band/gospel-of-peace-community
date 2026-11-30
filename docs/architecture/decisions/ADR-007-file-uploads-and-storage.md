# ADR-007: File uploads and object storage

- **Status:** Accepted
- **Date:** 2026-11-30
- **Decision owners:** Gospel of Peace Community platform product owner
- **Scope:** Shared multi-tenant church platform

## Context

The platform needs tenant-owned images and documents for church branding, page content, events, publications and other approved modules. Files must remain isolated between tenants, must not depend on an application's ephemeral filesystem, and must support public and private access patterns. Uploads are also an untrusted-input boundary and must be validated before they become available.

## Decision

### Storage provider and access

1. Use S3-compatible object storage, with AWS S3 as the preferred initial provider, subject to confirming the required region, residency, security and contractual requirements.
2. Store file bytes in object storage and store tenant-scoped metadata and object keys in PostgreSQL. Do not store uploaded files on the Render web service's ephemeral filesystem.
3. Keep the storage bucket private by default. Public assets may be served through an explicitly approved public delivery path/CDN; private files are delivered only through short-lived, narrowly scoped signed URLs.
4. Never expose storage credentials or permanent private object URLs in browser code.
5. The API authorizes every upload and download using the server-resolved tenant, authenticated identity, permission and record ownership. A client-supplied tenant ID or object key is not authorization.
6. Use server-generated, opaque object keys with tenant scoping in metadata. Do not use user-provided filenames as storage paths.

### Initial upload allowlist

The initial general-purpose CMS upload allowlist is deliberately conservative:

- Images: JPEG, PNG and WebP.
- Documents: PDF.

Do not accept SVG, HTML, JavaScript, executables, archives, or arbitrary file types in the initial release. Office documents and direct audio/video uploads are out of scope until separately assessed and approved. Livestreams and hosted video may initially use approved external providers or embed/link workflows.

Validate extension, declared MIME type and actual file signature/content; do not trust browser-provided MIME metadata. Apply image dimension/pixel limits and configurable per-file size limits. Re-encode images where appropriate and strip unnecessary metadata. Reject malformed, mismatched, oversized or unsupported files.

### Upload security and lifecycle

- Authorize upload initiation and completion on the server.
- Use short-lived presigned upload/download operations with strict object, method, content-type and size constraints; never issue broad bucket credentials.
- Upload into a quarantine/pending state. Do not publish or serve a file until required validation and, where configured/appropriate, malware scanning have passed.
- Keep tenant ownership on every media asset record and enforce tenant isolation for metadata and object access.
- Use least-privilege storage policies and separate staging/production buckets or equivalent isolated prefixes and credentials.
- Clean up abandoned multipart uploads, failed/quarantined files and unreferenced objects through controlled lifecycle jobs.
- Apply retention and deletion rules consistent with the data category and applicable privacy requirements; deletion workflows must consider backups and legal holds.
- Record security-relevant upload, publish, access and deletion events without logging file contents or sensitive signed URLs.

### Quotas and limits

Support configurable per-tenant storage quotas and per-file limits. Limits should be tied to the tenant's plan/entitlements, with any Super Admin override explicit, audited and time-bounded where appropriate. Enforce quotas server-side at upload initiation and completion; do not rely on the UI. Exact launch quota and per-file numeric values remain configuration/product settings to be set before implementation and deployment, rather than hard-coded assumptions in this ADR.

## Consequences

### Positive

- Tenant-owned assets are isolated from application deployment lifecycle.
- Public and private files have distinct, enforceable access paths.
- The allowlist and validation pipeline reduce file-upload attack surface.
- Quotas provide a foundation for subscription plans and predictable storage costs.

### Trade-offs

- Presigned upload flows, validation/quarantine and lifecycle cleanup add backend work.
- AWS S3 region, backup, logging and subprocessor locations must be verified against the India-first data-residency baseline.
- Direct video and office-document uploads are deferred, which may require a later dedicated media workflow.

## Implementation acceptance criteria

- Cross-tenant metadata and object access tests pass, including guessed keys and expired/replayed signed URLs.
- Unsupported, spoofed, malformed and oversized files are rejected.
- Private files cannot be fetched anonymously or through another tenant's session.
- Quotas are enforced server-side under concurrent uploads.
- Storage credentials are absent from frontend bundles and repository history.
- Quarantine, scanning/validation, abandoned-upload cleanup, deletion and audit behavior are tested.
- Staging and production storage access are separated.
- The selected storage region and provider chain are reviewed against the data-residency decision before production use.

## Related decisions

- [ADR-001: Render hosting](ADR-001-render-hosting.md)
- [ADR-006: Privacy, data residency and compliance](ADR-006-privacy-data-residency-compliance.md)
- [ADR-004: Subscription-ready billing](ADR-004-subscription-ready-billing.md)
