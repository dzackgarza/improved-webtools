# Implementation Plan: One response-owning generic HTTP transport

**Branch**: `002-single-http-transport` | **Date**: 2026-12-15 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/002-single-http-transport/spec.md`

## Summary

Replace the generic HTTP path in `src/index.ts` with one direct-argv curl GET transport that owns response metadata and exact decoded body artifact. Classification and extraction consume that exact artifact: HTML/text feeds existing w3m over stdin, PDF retains exact bytes as `document.pdf` and never enters w3m. Enforce one shared decoded-byte cap during streaming using #49's `WEBFETCH_PDF_MAX_BYTES` (default 10,485,760), make transfer completion and extractor success jointly necessary for complete result/cache, and preserve proxy/SOCKS behavior by keeping curl instead of Bun fetch.

## Technical Context

**Language/Version**: TypeScript/Bun (existing repo).

**Primary Dependencies**: existing curl deployment dependency (observed 8.5.0 on rack/issue and local; structured write-out fields selected require curl >= 7.84.0); existing w3m; Bun.spawn/fs; no new HTTP client dependency.

**Storage**: Owned temporary files for response body/result `document.pdf`; existing JSON generic cache and `/tmp` oversized full report path preserved.

**Testing**: Focused Bun tests in `tests/unit/searxng-search.test.ts` using real loopback curl/w3m for primary transport behavior; external arXiv 429/503/fallback and forced w3m-failure cases use controlled command fakes/mocks because real external arXiv/forced extractor failure are unavailable offline (proof limitation recorded in debt.md); `bunx tsc --noEmit` blocked by harness safety net, recorded unverified gap. No broad suite/Docker/Lean builds.

**Target Platform**: OpenCode plugin runtime (Bun/TypeScript) on Linux deployment hosts.

**Project Type**: Single project plugin + MCP wrapper.

**Performance Goals**: No new timing/perf target; preserve existing deadline/proxy behavior.

**Constraints**: Keep curl due Bun fetch documented SOCKS proxy limitation; no user proxy setup; single GET per logical retrieval (redirects internal, explicit arXiv distinct fallback allowed); no shell interpolation/raw header parser/HEAD; preserve public tool interfaces, domain handlers, arXiv diagnostics/fallback, cache TTL/key/refresh/binary exclusion, complete-content contract; 20,000-token threshold presentation only.

**Scale/Scope**: Generic fetch transport and dispatch in `src/index.ts`; focused tests; README dependency/cap documentation. Domain handlers/browser/media remain separate (#48/#49/#51).

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

- W3 complete content: PASS — in-policy results complete inline <=20,000 tokens or full saved file; resource rejection is error, never slice.
- W4/W5: PASS — existing diagnostic untrusted labels/report preserved.
- W6 exact/fail honestly: PASS — direct curl structured response, honest transfer/extractor/cap failures, preserved arXiv diagnostics.
- W7 one implementation: PASS — one generic transport owner; #51 consumes it; #48/#49 extend.
- W9 evidence: PASS — controlled loopback fixtures through public tool entry point; focused checks.

## Project Structure

### Documentation (this feature)

```text
specs/002-single-http-transport/
├── spec.md
├── plan.md
└── tasks.md
```

### Source Code (repository root)

```text
src/
└── index.ts
tests/
└── unit/
    └── searxng-search.test.ts
README.md
```

**Structure Decision**: Single-project existing layout; generic transport lives with existing dispatch in `src/index.ts` until #51 moves the owner; no new module/CLI.

## Design decisions and implementation approach

- **Transport**: direct `Bun.spawn` curl argv (no `sh -lc`), e.g. curl `--silent --show-error --location --compressed --max-time 30` with structured write-out (`%{response_code}`, `%{content_type}`, `%{url_effective}`, `%header{content-length}`) on stdout and body to an owned temp file (`-o`). Parse only the structured write-out fields (not human HTTP headers). Preserve curl proxy/no-proxy environment behavior and deadline. Cancellation/timeout kills process and cleans temp artifact.
- **Response ownership & classification**: one result `{statusCode, contentType, contentLength?, effectiveUrl, bodyPath, bytes/completion}`; media type `application/pdf` selects PDF path (exact bytes artifact `document.pdf`, reported actual media type and Content-Length only when present, no w3m, cache excluded); otherwise w3m consumes exact body bytes on stdin (`w3m -dump -T text/html`), with extraction success and transport completion both required. Source URL report stays requested URL (except arXiv fallback).
- **Resource boundary**: shared `getWebfetchMaxBytes()` reads `WEBFETCH_PDF_MAX_BYTES` (default `10_485_760`, matching #49 policy) and validates positive integer with loud assertion on invalid values (deliberate difference from #49/PR #56 fallback default, consistent with existing cache env validation); during curl streaming, monitor the owned body artifact's decoded byte size (stat polling while curl runs and again after exit before extraction), kill curl with SIGKILL at cap, delete owned artifact, fail observably naming `WEBFETCH_PDF_MAX_BYTES` and configured bytes, no cache. Wire transfer bounded by same terminated stream/deadline/cancel; Content-Length only reported when actual header present and never inferred from size. Extracted output complete for decoded-in-policy responses; no separate byte cap; 20,000 tokens solely presentation threshold. Extractor process failure observable failure/cleanup/no cache.
- **Transfer completeness**: require curl exit 0 and expected completion; nonzero (e.g., 18 partial), early disconnect before Content-Length, timeout, cancellation, or extractor nonzero -> observable failure (diagnostic header + concrete cause) with cleanup and no cache write; subsequent normal fetch retrieves full body. Actual HTTP error response (e.g., 404/500) with complete transfer keeps status/body distinct from curl process failure and preserves existing extraction/cache behavior; arXiv 429/503 diagnostic/fallback preserved with distinct fallback Source URL.
- **Removals**: delete `fetchHttpMetadata`, raw-header parser, shell pipeline in `fetchWebContentWithW3M`, second retrieval in `downloadPdfToTemp`; inline dispatch consumes single result; no compatibility transport.
- **Documentation/tests**: README records curl >= 7.84.0 requirement, observed provenance (rack/local curl 8.5.0; repository CI uses unpinned `ubuntu-latest` system curl), and `WEBFETCH_PDF_MAX_BYTES` default 10,485,760 decoded-byte cap meaning. Focused loopback tests use public `webfetch` entry points and cover HEAD/GET disagreement (no HEAD request), redirect+compressed with relative-link/Unicode HTML, ordinary requested Source URL, arXiv fallback Source URL, proxy/no-proxy env preservation and existing deadline arguments, PDF exact bytes/metadata/no-w3m/binary cache exclusion, gzip encoded-below/decoded-above cap, unknown-length oversized stream aborting while sender still has data (monitor kills before sender completion), partial transfer/cancellation/no cache/cleanup/follow-up full fetch (HTML and PDF), inline threshold both sides, extractor nonzero failure cleanup/no cache, complete HTTP 404/500 error body distinguished from nonzero curl/partial failure, generic cache key/TTL/refresh and oversized report file. Existing shell-curl-mock tests in `tests/unit/searxng-search.test.ts` are updated to the single-GET transport/loopback fixtures.

## Complexity Tracking

| Violation | Why Needed | Simpler Alternative Rejected Because |
|-----------|------------|-------------------------------------|
| Shared `WEBFETCH_PDF_MAX_BYTES` cap enforced by streaming monitor | Audit IWT-071-DECODED-BUDGET-01 requires decoded-byte bound before full materialization and reuse of #49 configured policy | Header/Content-Length or post-buffer check fails compressed/unknown-length cap; a second cap would conflict with #49 policy |
| Owned temp body artifact + structured write-out parsing | Single response-owning transport preserving exact bytes for PDF/w3m and transfer completion | Bun fetch ignores SOCKS proxy env; shell pipelines mask producer status and raw handler parsing duplicates HTTP semantics |
