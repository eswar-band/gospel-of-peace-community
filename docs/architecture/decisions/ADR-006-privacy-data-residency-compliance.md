# ADR-006: Privacy, Data Residency and Compliance Baseline

- **Status:** Accepted
- **Date:** 2026-11-30
- **Decision owner:** Product owner
- **Scope:** Initial multi-tenant church-platform release

## Context

The platform will process information for multiple churches and their members. Some content may be sensitive, including prayer requests, children's information, healthcare-related information and financial records. The platform needs a privacy-first baseline before production data is onboarded.

## Decision

Adopt the following initial principles:

1. **India-first data residency target:** Prefer an India-based hosting region for production application data and databases where the selected provider and required services support it. Confirm actual region availability for every service, including database, backups, logs, object storage, email and monitoring, before launch. Do not claim that all data remains in India until the complete data flow and provider terms have been verified.
2. **Data minimization:** Collect only information needed for a clearly defined platform or church purpose. Avoid collecting sensitive information through generic profile fields or public CMS forms.
3. **Purpose limitation and access control:** Document why each category of personal data is collected, who can access it, and how it is used. Enforce least privilege and tenant isolation server-side.
4. **Retention and deletion:** Define retention periods by data category and operational/legal need. Implement documented deletion, archival and backup-expiry processes. Do not retain information indefinitely by default.
5. **Privacy by design:** Use privacy review and data classification when designing new features, integrations, exports, analytics and third-party services.
6. **Sensitive modules require separate approval:** Do not launch operational child-care, sponsorship, student administration, patient/healthcare or care-home resident records until their requirements, threat models, consent flows, access controls, retention rules and legal review have been completed.
7. **Legal and compliance review before production use:** Obtain qualified legal/privacy advice for applicable Indian and other relevant laws, regulations, contractual obligations and sector-specific requirements. Determine applicability based on actual data, users, services and operating locations; this ADR does not declare that the platform is certified or compliant with any particular law.
8. **Vendor and cross-border review:** Review data processing terms, subprocessors, international transfers, breach notification commitments, deletion capabilities and security controls for every provider that may process personal data.
9. **Incident readiness:** Establish a documented security/privacy incident response process, including assessment, containment, evidence preservation, escalation and legally required notifications.

## Data classification baseline

At minimum, classify data into:

- **Public:** approved public website content and public event details.
- **Internal:** operational configuration and non-public church administration information.
- **Personal:** member profiles, contact details and account information.
- **Sensitive / restricted:** confidential prayer requests and any child, health, financial, safeguarding or similarly sensitive records.

Classification must drive access policy, storage, logging, encryption, retention and export behavior. Avoid placing sensitive record contents in ordinary application logs, analytics events or audit metadata.

## Architectural implications

- Maintain a data inventory that records data category, purpose, tenant ownership, storage location, processors, access roles and retention policy.
- Encrypt data in transit and at rest using provider-supported controls; manage secrets and encryption keys outside source control.
- Keep production and staging data separated. Do not copy real sensitive production data into development or test environments.
- Use synthetic or properly anonymized data for development and automated tests.
- Apply stronger controls to restricted data, including narrowly scoped permissions, explicit audit events and private object storage where applicable.
- Ensure backups, logs, monitoring, email and object storage are included in residency and retention reviews.
- Provide mechanisms to correct, export or delete personal data where required, subject to verified legal and operational obligations.
- Review consent and authorization before publishing identifiable images or stories, especially involving children and vulnerable people.

## Consequences

### Benefits

- Establishes a privacy-first baseline before sensitive data is introduced.
- Makes India the preferred initial production data location while requiring verification of the complete service chain.
- Reduces unnecessary collection and long-term retention of personal information.
- Creates explicit gates for sensitive operational modules.

### Trade-offs

- Provider region and subprocessor capabilities may constrain the final hosting topology.
- Data inventories, retention automation, privacy reviews and incident readiness add implementation and operational work.
- Some future modules will require specialist legal, security and safeguarding review before release.

## Production launch gates

Before onboarding real users or production personal data:

- Verify and document the location of application data, databases, backups, object storage, logs and relevant subprocessors.
- Complete a data inventory and retention schedule.
- Complete applicable legal/privacy review and publish appropriate privacy notices and consent flows.
- Verify access controls, tenant isolation, encryption, backup restoration and incident response.
- Ensure staging and development environments do not contain unapproved production personal data.

Before any child, healthcare, financial or other high-risk operational module is enabled, complete a separate module-specific privacy impact assessment, threat model, safeguarding review where relevant, and legal approval.

## Future decisions

Record separate decisions for detailed retention periods, consent and rights workflows, incident notification procedures, encryption/key management, and each sensitive operational module. These require confirmed product requirements and qualified review.

**This ADR is an architectural baseline, not a legal opinion or compliance certification.**
