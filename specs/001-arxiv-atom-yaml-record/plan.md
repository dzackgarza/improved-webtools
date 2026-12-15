# Implementation Plan: One validated arXiv Atom/YAML record

**Branch**: `001-arxiv-atom-yaml-record` | **Date**: 2026-12-15 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/001-arxiv-atom-yaml-record/spec.md`

## Summary

Replace regex Atom extraction and hand-written YAML in `src/webfetch-handlers/domains/arxiv.ts` with `saxes` namespace-aware parsing, the `yaml` document API, and one Zod-validated persisted record that owns existing snake_case fields, artifact paths, sizes, status, timestamps, notes and parser provenance. Derive report, BibTeX and summary from that record, preserve existing build/hit/refresh behavior, add metadata-only repair for legacy schema-valid records on ordinary fetch, and add an explicit `repair_metadata` arXiv-only tool argument for repairable malformed/schema-invalid/missing metadata while keeping default rejection non-mutating. No new CLI/service/storage.

## Technical Context

**Language/Version**: TypeScript/Bun (existing repo).

**Primary Dependencies**: existing `zod`; add maintained `saxes` and `yaml` (issue #70 named parsers).

**Storage**: existing per-paper filesystem library layout (`metadata.yaml`, `SUMMARY.md`, `<id>.bib`, `<id>.pdf`, `<id>_source.tar.gz`, `source/`, optional `<id>.md`/`<id>.html`).

**Testing**: Focused Bun tests in `tests/unit/webfetch-handlers/handlers.test.ts` and public tool-path `tests/unit/searxng-search.test.ts` via `just test-file` with `Focused preparation: just install-ts` declared on Unit 1; MCP schema assertion in `mcp-server/tests/test_server.py`; `just typecheck`/`bunx tsc --noEmit` where available (blocked by harness safety net in this lightweight task, recorded gap). No broad suite/Docker/Lean builds.

**Target Platform**: OpenCode plugin runtime (Bun/TypeScript).

**Project Type**: Single project with plugin source and MCP wrapper.

**Performance Goals**: No new timing/perf target; retain existing three-second polite spacing guidance only as existing text/behavior, no new network calls in valid hits/repair beyond Atom metadata.

**Constraints**: Existing artifact layout & URL normalization; preserve complete-content and service-error contracts; zero network on current valid hits; no PDF/source requests in metadata-only repair; preserve unknown YAML extension keys/comments; malformed default rejection non-mutating; explicit full refresh unchanged.

**Scale/Scope**: Bounded arXiv handler + tool schema optional parameter + focused tests + README dependency/behavior documentation.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

- W1/W2 shadowing/local data: PASS — no new tool id/CLI; extends existing webfetch optional arg.
- W3 complete content: PASS — arXiv report/output unchanged contract.
- W4/W5: PASS — output labels/tool data unchanged.
- W6 exact/fail honestly: PASS — established parsers (`saxes`/`yaml`), malformed cache non-mutating, arXiv errors preserved; issue #70 explicitly requires established format parsers.
- W7 single implementation: PASS — one schema/record/path builder; #51 consumes this owner; no duplicate codec.
- W9 evidence: PASS — public fetch/reread/repair tests.

## Project Structure

### Documentation (this feature)

```text
specs/001-arxiv-atom-yaml-record/
├── spec.md
├── plan.md
└── tasks.md
```

### Source Code (repository root)

```text
package.json
bun.lock
src/
├── index.ts
└── webfetch-handlers/
    └── domains/
        └── arxiv.ts
tests/
└── unit/
    ├── searxng-search.test.ts
    └── webfetch-handlers/
        └── handlers.test.ts
mcp-server/
├── README.md
├── server.py
└── tests/
    └── test_server.py
README.md
```

**Structure Decision**: Single-project existing layout; one canonical metadata codec in the existing arXiv domain handler; `src/index.ts` only passes explicit repair option through existing webfetch tool schema.

## Design decisions and implementation approach

- **Atom parsing**: `saxes` `SaxesParser({ xmlns: true })` with local names/namespace URIs for Atom core (`<entry>`, `<title>`, `<author><name>`, `<summary>`, `<published>`, `<updated>`, `<category term=...>`) and arXiv schema (`http://arxiv.org/schemas/atom` for `primary_category`, `doi`, `journal_ref`); decode entities exactly once via parser; whitespace normalization for text; author names exclude affiliation text; `primary_category` comes only from `arxiv:primary_category` (empty string if absent; ordinary categories never substitute).
- **Persisted schema**: one `z.object` with existing snake_case keys plus `parser_provenance: z.string().optional()` (absent/legacy provenance is schema-valid legacy provenance; current records set the literal `saxes-yaml-v1` value) to identify current records; infer type; existing optional/output fields (`markdown_path`, `html_path`), numeric sizes, `cache_status` includes `built|hit|refreshed|repaired`, timestamps, notes. `buildArtifacts` stays path builder; record assembled once at build/repair; report/BibTeX/summary derived from record.
- **YAML IO**: `parseDocument` from `yaml`; check `doc.errors` and validate `doc.toJS()` with schema; preserve unknown fields/comments via document `set`/serialization for timestamp update and legacy in-place repair; serializer for fresh build. Remove listed hand-written helpers and duplicate assembly.
- **Legacy repair / explicit repair**: current-schema valid record hits offline (zero network) with timestamp update; legacy/absent provenance schema-valid record triggers Atom-only metadata fetch/validation, in-place YAML update, derived BibTeX/summary regeneration, preserved PDF/source/converted bytes, status `repaired`; Atom failure fails non-mutating. Default malformed/ill-typed/unreadable path rejects non-mutating. Optional `webfetch` argument `repair_metadata?: boolean` on arXiv library URLs performs metadata-only repair for missing/malformed/schema-invalid metadata with existing usable artifacts; filesystem-unreadable paths (EISDIR/permission) fail non-mutating; non-arXiv rejects argument. Explicit `overwrite_cache: true` unchanged full refresh.
- **Dependencies**: add `saxes` and `yaml` to `package.json` and update `bun.lock` via `bun install` (explicit dependency preparation; focused checks after).

## Complexity Tracking

| Violation | Why Needed | Simpler Alternative Rejected Because |
|-----------|------------|-------------------------------------|
| Two new runtime deps (`saxes`, `yaml`) | Issue #70 explicitly requires established namespace-aware XML and standard YAML document parser/writer; hand-rolled regex/YAML caused observed metadata corruption and duplication | Regex + hand YAML remains incorrect on namespaces/entities/comments/unknown fields; DOM parser is larger than needed for one feed entry |
| Optional `repair_metadata` webfetch arg | Issue requires explicit metadata-only repair path without silently changing default malformed-cache rejection and without new CLI/service | Automatic repair would violate explicit default rejection contract; separate CLI/service forbidden by #70 |
