# Feature Specification: One validated arXiv Atom/YAML record

**Feature Branch**: `001-arxiv-atom-yaml-record`
**Created**: 2026-12-15
**Status**: Draft
**Input**: Owner request recorded in `.specify/workflows/runs/8a69519f/request.md`; owning issue [dzackgarza/improved-webtools#70](https://github.com/dzackgarza/improved-webtools/issues/70) body and `github-issue-spec-audit:v1` comment (IWT-070-LEGACY-01).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Read authoritative arXiv metadata through the public tool (Priority: P1)

An OpenCode caller fetches an `arxiv.org` URL through `webfetch`. The returned report, persisted `metadata.yaml`, `SUMMARY.md` and `.bib` agree with the authoritative Atom entry: affiliation-bearing authors are present without dropping names, `arxiv:primary_category` is selected independently from the first `<category>`, and character/named references are decoded exactly once.

**Why this priority**: Wrong durable metadata and citations persist across cache hits; the issue reports concrete production data failures.

**Independent Test**: Use a local synthetic arXiv feed fixture with an author name plus affiliation, categories `math.AG` then `math.NT`, explicit `arxiv:primary_category` `math.NT`, title `A &amp;lt; B &#x3B1;`, DOI and journal reference; run public `fetchArxivLibraryContent` (and the `webfetch` tool path) against mocked fetch/commands and assert report content, metadata YAML, summary and BibTeX.

**Acceptance Scenarios**:

1. **Given** an empty library and the valid feed fixture, **When** `fetchArxivLibraryContent` runs in default mode, **Then** status is `built`, returned report and persisted `metadata.yaml` contain authors `Alice Example` (affiliation not part of author name), `primary_category: "math.NT"`, decoded title `A &lt; B α`, DOI and journal reference; `SUMMARY.md` and `.bib` contain the same corrected fields; artifacts use the existing layout.
2. **Given** the built library, **When** the same or normalized URL is fetched again, **Then** status is `hit`, zero upload/download network requests occur, `last_accessed_at` updates through the YAML document, and comments/unknown extension fields in `metadata.yaml` survive.

---

### User Story 2 - Repair legacy schema-valid metadata without discarding assets (Priority: P1)

An existing library contains metadata produced by the legacy regex/hand-written YAML parser (schema-valid but semantically wrong: wrong `primary_category`, missing author, entity text wrong) plus usable PDF, source/converted files, BibTeX and `SUMMARY.md`. An ordinary fetch verifies/repairs metadata from Atom only, preserves PDF/source bytes without downloading them, regenerates metadata-derived outputs, and a second ordinary fetch returns the corrected fields from cache.

**Why this priority**: The audit finding IWT-070-LEGACY-01 identified that a fresh-only fix leaves existing libraries wrong indefinitely.

**Independent Test**: Seed the paper directory with legacy parser outputs including `primary_category: math.AG`, BibTeX and `SUMMARY.md`, and known bytes for PDF/source/converted files; run ordinary fetch and assert corrected metadata/report/BibTeX/summary, preserved exact PDF/source bytes, no PDF/source URL requests, and then run a second ordinary fetch asserting zero network and corrected fields.

**Acceptance Scenarios**:

1. **Given** seeded legacy schema-valid metadata plus PDF/source artifacts, **When** ordinary fetch runs, **Then** only the Atom API is requested, status is `repaired`, `metadata.yaml` is updated in place through the YAML document preserving unknown extension fields and comments, `SUMMARY.md` and `.bib` regenerate from the corrected record, and PDF/source/converted bytes are unchanged.
2. **Given** that same library after repair, **When** ordinary fetch runs again, **Then** status is `hit`, zero network requests occur, and the corrected author/category/title appear.
3. **Given** legacy metadata and an unreachable/failing Atom request, **When** ordinary fetch runs, **Then** it fails without mutating metadata, derived files or artifacts; current-schema valid records still hit offline with zero network.
4. **Given** malformed YAML, ill-typed/schema-invalid metadata values, or an unreadable metadata path (EISDIR), **When** ordinary fetch runs, **Then** malformed YAML rejects via YAML document errors, ill-typed/schema-invalid values reject via schema validation, and filesystem-unreadable paths propagate their filesystem read error (e.g. EISDIR); all do so without network requests or mutation.

---

### User Story 3 - Explicit metadata-only repair and full refresh (Priority: P2)

An operator or caller has a library whose metadata is malformed YAML (syntax-unreadable), schema-invalid, or missing while usable PDF/source artifacts exist (filesystem-unreadable metadata paths are excluded and fail without mutation). They invoke the explicit metadata-only repair path; it rebuilds only metadata and its derivatives from Atom while preserving artifacts. `overwrite_cache: true` remains full refresh.

**Independent Test**: Seed a repairable library with malformed metadata and existing PDF/source bytes; invoke explicit repair; assert status `repaired`, corrected metadata/derivatives, preserved bytes, Atom-only network. Separately invoke `overwrite_cache: true` and assert paper directory is removed/rebuilt and status `refreshed`.

**Acceptance Scenarios**:

1. **Given** malformed or schema-invalid metadata (or missing metadata with existing PDF/source artifacts) plus usable PDF/source/converted artifacts, **When** explicit metadata-only repair runs, **Then** only Atom metadata is fetched, a valid record is persisted (existing parseable YAML document updated preserving unknown fields/comments; syntax-unreadable or missing document written as serialized validated record), BibTeX and summary regenerate, PDF/source/converted bytes remain unchanged, and status is `repaired`.
2. **Given** any arXiv URL and `overwrite_cache: true`, **When** fetch runs, **Then** the existing paper directory is removed and all artifacts rebuild, status `refreshed`; stale source files disappear.
3. **Given** a non-arXiv URL with the explicit metadata-only repair argument, **Then** the request rejects that argument explicitly instead of applying arXiv repair.

---

### Edge Cases

- Atom feed with multiple categories and explicit `arxiv:primary_category` not first; missing extension fields (including absent `arxiv:primary_category`) become empty strings; ordinary categories never substitute for the primary category.
- Author element containing `<name>` and `<affiliation>` child elements; whitespace normalization must not duplicate or lose text; entity references decode exactly once.
- XML namespace prefixes and default Atom namespace; malformed/failing Atom response keeps current arXiv error semantics.
- Existing metadata YAML containing unknown extension keys and comments must survive valid hit and legacy repair; serializing a new record uses existing snake_case keys and layout.
- Missing optional Pandoc output paths; raw-TeX fallback for non-tar source; unsafe tar entry rejection; numeric sizes recorded; processing notes/status preserved.
- Explicit metadata repair when artifacts are absent (not repairable) must fail without pretending a full download happened.
- All existing arXiv service diagnostics/fallback behavior and generic cache exclusion remain unchanged.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Atom parsing MUST use a maintained namespace-aware XML parser (`saxes`) for Atom core and `http://arxiv.org/schemas/atom` extensions; provider-specific field selection normalizes text and decodes character/named references exactly once. `xmlEntityDecode` and bespoke regex Atom extractors MUST be removed.
- **FR-002**: The handler MUST select `arxiv:primary_category` explicitly for `primary_category`; ordinary `<category>` elements never substitute when the extension is absent (the field is empty string). It MUST extract all author names even with affiliation/other children, DOI, journal reference, title, abstract, published/updated dates, categories, and existing IDs/URLs.
- **FR-003**: Exactly one Zod schema MUST validate the persisted record, infer its TypeScript type, use existing snake_case keys, and cover existing fields including artifact paths, PDF/source sizes, `cache_status`, timestamps, processing notes, optional markdown/html paths and parser provenance (`parser_provenance` is optional in the schema so absent/legacy provenance is schema-valid legacy provenance, not a missing required field; current records set the literal provenance value); the domain path builder remains layout owner.
- **FR-004**: YAML MUST be read/written with the standard `yaml` library. Reading MUST use `parseDocument`, check document errors and validate `toJS()` through the single schema. Access-time updates and in-place metadata repairs MUST use document `set`/serialization preserving unknown extension fields and comments where parseable. The listed hand-written helpers (`yamlString`, `yamlList`, `parseYamlJsonString`, `parseYamlList`, `updateYamlTimestamp`, handwritten `buildMetadataYaml`) and duplicated field assembly at call sites MUST be removed.
- **FR-005**: The returned report, BibTeX and `SUMMARY.md` MUST derive from the same validated record; summary remains the publication snapshot and a normal valid hit updates only access metadata/reports, not regenerating the snapshot.
- **FR-006**: Existing build/hit/refresh contracts remain: identical URL normalization/artifact layout; valid current-schema hit zero network and timestamp update; `overwrite_cache: true` full delete/rebuild status `refreshed`; explicit refresh removes stale files; raw-TeX fallback and optional Pandoc outputs retained; generic cache exclusion and error behavior retained.
- **FR-007**: Legacy schema-valid records (absent/legacy parser provenance, where absent/legacy provenance is valid rather than a missing required field) MUST be metadata-revalidated on ordinary fetch from authoritative Atom without requesting PDF/source URLs, updating `metadata.yaml` in place (preserving unknown fields/comments), regenerating BibTeX/summary, preserving PDF/source/converted bytes, returning corrected fields/status `repaired`; a second ordinary fetch is a zero-network `hit` with corrected fields. If Atom revalidation fails, fail without mutation.
- **FR-008**: Malformed YAML, ill-typed/schema-invalid metadata values (including records missing required fields, excluding optional/legacy provenance) and filesystem-unreadable metadata paths keep their non-mutating default rejection (no network/mutation): malformed YAML rejects via YAML document errors, ill-typed/schema-invalid values reject via schema validation, and filesystem-unreadable paths propagate their filesystem read error (e.g. EISDIR). An empty library or missing `metadata.yaml` is not a default rejection: existing default fetch builds the library (fetching Atom/PDF/source and writing metadata, status `built`), preserving the pre-change build/refresh contract for existing artifact-bearing libraries with missing metadata. An explicit metadata-only repair path invoked via optional `webfetch` argument `repair_metadata: true` (accepted only for arXiv library URLs; documented in README; forwarded by the MCP wrapper) repairs repairable existing libraries with usable PDF/source artifacts whose metadata is missing (with existing artifacts), malformed YAML, or schema-invalid: it fetches Atom only, updates parseable YAML in place (preserving unknown keys/comments) or writes a validated metadata document when missing/syntax-unreadable, regenerates BibTeX/summary, preserves PDF/source/converted bytes, and returns `repaired`. Filesystem-unreadable metadata paths (EISDIR/permission/read errors) are not overwritten and fail without mutation even when repair is requested; non-arXiv or artifact-less requests fail honestly. Full refresh remains `overwrite_cache: true`.
- **FR-009**: No new CLI/storage service is introduced; #51 consumes this single owner rather than another metadata codec. The MCP `webfetch` wrapper exposes the same optional `repair_metadata` argument and forwards it to the plugin tool; root README and `mcp-server/README.md` document it under webfetch parameters/special handling; MCP schema test asserts exposure.
- **FR-010**: Focused tests MUST exercise public fetch/cache reread paths for fresh valid fixture, valid hit, explicit refresh, malformed/ill-typed/EISDIR rejection, legacy schema-valid repair (including preserved bytes and absence of PDF/source requests), offline legacy failure, explicit metadata-only repair, raw-TeX fallback and optional Pandoc outputs.

### Key Entities

- **ArxivMetadata**: normalized Atom record fields (`arxivId`, `title`, `authors`, `abstractText`, `categories`, `primaryCategory`, dates, `doi`, `journalRef`, abstract/pdf/source URLs).
- **PersistedArxivRecord**: one Zod-validated snake_case YAML document mapping all durable metadata, artifact path/size fields, optional conversion paths, cache status, timestamps, processing notes and parser provenance.
- **Derived outputs**: returned library report, BibTeX citation and `SUMMARY.md`, all derived from the validated record plus path builder.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Public fetch and subsequent ordinary cache reread on the valid feed fixture return exact expected author list, `primary_category`, once-decoded title, DOI and journal reference in report/YAML/summary/BibTeX.
- **SC-002**: Existing valid YAML files round-trip without losing unknown extension keys or comments; no listed hand-written helpers remain in `arxiv.ts`.
- **SC-003**: Legacy repair preserves exact PDF/source bytes, makes no PDF/source network request, and second ordinary fetch shows corrected fields with zero network.
- **SC-004**: Malformed/unreadable cache default failure remains non-mutating; explicit metadata repair succeeds for repairable records; explicit refresh removes stale artifacts.
- **SC-005**: Focused handler test and `bunx tsc --noEmit` pass without broad suite/Docker/Lean builds.

## Design rationale and decisions

- **Problem and purpose**: `webfetch` on `arxiv.org` maintains a durable per-paper library; callers need report, metadata, summary and citation to match authoritative Atom and need existing libraries repaired rather than purged or re-downloaded. This feature adds no tool/CLI/storage service (AGENTS.md Shadowing Mandate; #70 "No new search service or CLI layer is needed").
- **Prior art**: arXiv API User's Manual §3.3.2.4 separates `arxiv:primary_category` from ordinary Atom `<category>` elements; `saxes` is a namespace-aware SAX XML parser named by #70; eemeli `yaml` document API (`parseDocument`, `toJS`, document `set`/serialization) preserves unknown extension fields/comments; existing handler/test layout and snake_case metadata keys are the compatibility baseline.
- **Selected design over alternatives**: reject regex Atom + hand YAML (keeps namespaces/entities/duplicated inventories broken), reject full DOM parser (larger surface than one entry), reject `yaml.parse`/`stringify` only (drops comments/unknown fields on timestamp updates). Select `saxes` + `yaml` document API + one Zod record derived once from normalized Atom + artifact stage; paths owned by existing builder; derived report/BibTeX/summary from the same record.
- **Legacy/repair decisions**: ordinary fetch of schema-valid legacy (absent/legacy provenance) records revalidates Atom metadata only; if Atom fails, fail without mutation, while current-schema valid hits remain offline zero-network. Malformed/ill-typed/schema-invalid metadata and EISDIR/permission read errors keep non-mutating default rejection; default fetch on an empty library or artifact-bearing library with missing metadata keeps the existing full build/refresh contract. Optional `repair_metadata: true` repairs missing (with existing usable artifacts)/malformed/schema-invalid records metadata-only (parseable update preserves unknown fields where parseable; syntax-unreadable/missing writes valid document); filesystem-unreadable paths fail without mutation. Explicit `overwrite_cache: true` remains full refresh. README documents `repair_metadata` and the MCP wrapper forwards it; no separate metadata codec exists.

## Assumptions

- `saxes` and `yaml` (maintained packages named by #70) are added as runtime dependencies; `yaml` is used through its document API.
- Existing artifact layout and snake_case metadata keys remain compatible; `parser_provenance` (or equivalent schema field) denotes current parser ownership so legacy records are identifiable without invalidating them.
- "Explicit metadata-only repair" is exposed by optional `webfetch` argument `repair_metadata: true`; this preserves existing behavior when absent and avoids a new CLI/storage service.
- A repairable existing library has usable PDF/source artifacts at the existing path-builder locations; absent artifacts require explicit full refresh.
