# ADR-005: Initial Content Languages

- **Status:** Accepted
- **Date:** 2026-11-30
- **Decision owner:** Product owner
- **Scope:** Initial multi-tenant church-platform release

## Context

The platform serves churches with potentially different language needs. The first release needs a clear language baseline without limiting future tenant onboarding or requiring separate website implementations.

## Decision

Launch with **English and Telugu** as the initial supported content languages, and design the platform for additional languages later.

- English is the initial default/fallback language for platform-level interface text and tenant content where a translation is not available.
- Telugu is supported as an initial content language, including Telugu Unicode text and appropriate font rendering.
- Tenant administrators can manage content in the languages enabled for their tenant. The platform should be able to configure the default language and available languages per tenant.
- Public pages should expose a clear language switcher when more than one language is enabled and a translation exists.
- Keep translations associated with stable content/page identifiers rather than duplicating pages or business records for each language.
- Store language identifiers using standard BCP 47 language tags (for example, `en` and `te`).
- Do not silently machine-translate or publish translated content. Translation completeness and publication state must be explicit per language.
- Provide a predictable fallback to the tenant default language when a requested translation is unavailable, while clearly avoiding the appearance that untranslated content is translated.
- Support Unicode end-to-end in the database, APIs, admin tools, search, exports and uploaded document metadata.
- Keep date, number and locale formatting separate from the language of the content.

## Architectural implications

- Add tenant language configuration, including default language and enabled language tags.
- Model localized fields or translation records against stable content entities. The precise schema should be selected during CMS contract design; avoid duplicating tenant ownership or authorization rules per language.
- Include locale/language in content API contracts and caching keys where responses differ by language.
- Ensure search indexing and filtering are language-aware as supported by the selected search implementation.
- Validate language tags and enforce that Church Admins can edit only languages enabled for their own tenant.
- Keep platform interface translations and tenant-authored content translations as distinct concerns.

## Consequences

### Benefits

- Supports the initial English- and Telugu-speaking church audiences.
- Establishes localization patterns before the CMS and theme engine are implemented.
- Allows further languages to be enabled without creating separate application copies.

### Trade-offs

- Content owners must supply and maintain translations; the platform does not guarantee translation quality.
- Language-aware CMS editing, search and fallback behavior add implementation and testing work.
- A language switcher should appear only where alternate-language content is actually available.

## Acceptance criteria

- A tenant can configure English and Telugu as enabled languages and select a default.
- Telugu text is stored, retrieved, edited and rendered without character corruption.
- Content translations remain linked to the same logical page/content entity and tenant.
- Missing translations follow the documented tenant-default fallback behavior.
- Users cannot edit or retrieve private content across tenant boundaries by changing a language parameter.
- The design allows additional BCP 47 language tags without schema redesign.

## Future decisions

Before expanding language coverage, define translation ownership, review/approval workflow if needed, right-to-left layout requirements for applicable languages, and whether platform-admin interface localization is required beyond English and Telugu.
