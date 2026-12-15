# Feature Specification: One response-owning generic HTTP transport

**Feature Branch**: `002-single-http-transport`
**Created**: 2026-12-15
**Status**: Draft
**Input**: Owner request recorded in `.specify/workflows/runs/eb4ab133/request.md`; owning issue [dzackgarza/improved-webtools#71](https://github.com/dzackgarza/improved-webtools/issues/71) body and `github-issue-spec-audit:v1` comment (IWT-071-DECODED-BUDGET-01, IWT-071-TRANSFER-COMPLETE-02).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - One generic GET response owns classification and bytes (Priority: P1)

An OpenCode caller fetches an ordinary HTTP(S) URL through `webfetch`. One curl GET transfer produces the response metadata and exact decoded body artifact; the same response classifies HTML/text versus PDF and feeds the extractor. HEAD/GET disagreement cannot split classification from body, and no second download occurs.

**Why this priority**: Current architecture performs curl HEAD + human-header parsing and a separate GET/pipeline; this is the core refactor request.

**Independent Test**: Run `webfetch` through public tool entry points against loopback HTTP fixtures whose HEAD and GET disagree, whose redirect lands on compressed content, and whose PDF response has exact bytes; count transport invocations and inspect returned route/source/media metadata and artifact bytes.

**Acceptance Scenarios**:

1. **Given** a loopback server where HEAD reports different status/type than GET, **When** `webfetch` fetches the URL, **Then** a single GET transfer supplies classification; the HEAD response is not requested and the GET body is used for extraction/artifact.
2. **Given** a redirect to compressed HTML with relative links and Unicode, **When** fetched, **Then** status/effective URL/media type come from the actual final transfer; extracted text remains equivalent to existing w3m behavior and complete content output contract holds.
3. **Given** a PDF response (`application/pdf`), **When** fetched, **Then** exact response bytes are retained as returned `document.pdf`, report states actual media type and Content-Length only when the actual header exists, and w3m is never called for the PDF body; PDF route excludes generic cache.

---

### User Story 2 - Enforce one shared decoded-byte/resource boundary (Priority: P1)

A caller fetches compressed or unknown-length content whose decoded size exceeds the shared configured #49 PDF size policy. The transport aborts streaming before full materialization, cleans up owned artifacts, returns an observable resource failure, and writes no cache entry.

**Why this priority**: Audit IWT-071-DECODED-BUDGET-01 requires measurable bounds and forbids header-only/post-buffer checks.

**Independent Test**: Use local HTTP fixtures: gzip encoded length below cap but decoded length above cap; oversized unknown-length response; ordinary in-policy responses on both sides of 20,000-token presentation threshold; assert abort/failure/cleanup/no cache and complete inline/file-free presentation for in-policy results.

**Acceptance Scenarios**:

1. **Given** a gzip response whose encoded Content-Length is below the shared decoded-byte cap (`WEBFETCH_PDF_MAX_BYTES`, default 10,485,760 bytes; same as #49's configured PDF size policy) but decoded body exceeds it, **When** fetched, **Then** transfer terminates at the decoded cap before full materialization, observable failure is returned, owned artifact is removed, and no cache entry is written.
2. **Given** an unknown-length response exceeding the decoded-byte cap, **When** fetched, **Then** streaming monitor aborts at cap, cleans up, returns failure, and writes no cache entry.
3. **Given** ordinary in-policy HTML responses below and above the 20,000-token inline threshold, **When** fetched, **Then** below returns complete inline content, above writes and reports the complete saved file path; 20,000 tokens remain solely presentation threshold and a resource rejection never masquerades as complete extract/cache entry.
4. **Given** the same oversized condition on the PDF/file path, **When** fetched, **Then** the same resource failure/cleanup applies and no partial binary artifact is offered as complete.

---

### User Story 3 - Transfer failure/cancellation never publishes or caches a partial extract (Priority: P1)

A controlled HTTP server sends valid response headers and a readable prefix then disconnects before declared Content-Length, or the host cancels after headers. The transport reports failure; extraction success cannot mask transport failure; no complete result or cache entry is published; a subsequent normal fetch retrieves the complete body.

**Why this priority**: Audit IWT-071-TRANSFER-COMPLETE-02 reports shell pipeline status masking curl failure and metadata-only checks missing body completion.

**Independent Test**: Loopback server writes valid headers + prefix then disconnects early (echoing declared Content-Length) and another cancels via AbortSignal after headers; run public `webfetch` with cache enabled and HTML/text and PDF cases; assert no complete-success output/cache and follow-up fetch returns full body.

**Acceptance Scenarios**:

1. **Given** a server sends `200`, valid headers and a prefix then disconnects before declared Content-Length, **When** fetched, **Then** curl nonzero transfer status causes observable failure, no successful result/cache entry is created, owned artifact is cleaned up, and a subsequent normal fetch obtains complete body rather than cached prefix.
2. **Given** host abort after headers/partial body, **When** cancellation occurs, **Then** transfer is terminated, observable cancellation/failure returned, no complete result/cache entry is published, and artifacts are cleaned up.
3. **Given** the same early-disconnect and cancellation faults on the PDF/file path, **When** fetched, **Then** no partial PDF is published as complete and cache binary exclusion remains.
4. **Given** any deliberate browser fallback policy (separate scope), **Then** a failed partial generic response is not relabeled complete by the generic transport.

---

### Edge Cases

- Curl structured write-out compatibility: use structured fields supported since curl 7.84.0 (`%{response_code}`, `%{content_type}`, `%{url_effective}`, `%header{content-length}`; observed deployment hosts are rack/local curl 8.5.0); header value is optional and absent when not received; never infer Content-Length from file size.
- Actual HTTP error bodies vs curl/process failures must be distinguished; preserve arXiv 429/503 diagnostics and distinct fallback source URL behavior.
- Preserve proxy/no-proxy behavior via existing curl execution; Bun fetch is not substituted because Bun fetch proxy options ignore SOCKS environment values and deployment uses curl proxy config.
- Preserve existing deadlines/timeout budget, `--compressed`, redirect following, source URL/report contracts, generic cache TTL/key/refresh, binary cache exclusion, oversized-content file reporting, authority labels; no extra user setup.
- Web fetch handlers for Wikipedia/YouTube/Reddit/GitHub, arXiv library, and public tool interfaces remain intact; #51 moves this single owner into common CLI/library.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Generic HTTP retrieval MUST use one maintained curl transport invoked directly with argv (no shell string/interpolation), following redirects and preserving `--compressed` and existing request deadline. One GET per logical retrieval (excluding redirects and explicitly required distinct fallback URLs); no HEAD classification, raw-header parser, or second download.
- **FR-002**: The transport MUST collect structured response metadata from the actual transfer (`response_code`, `content_type`, `url_effective`, optional actual `content-length` header) and decoded response bytes to an owned temporary artifact, returning one result for classification and extraction.
- **FR-003**: Classification and extraction MUST consume that exact artifact: HTML/text invokes existing w3m extractor over the retrieved bytes on stdin (not URL, no byte rewriting for base resolution; relative-link rendering preserved); `Source URL` in the success report remains the requested URL (existing contract), effective URL is internal structured metadata only, and distinct arXiv fallback results continue to report the fallback source URL. PDF retains exact bytes as returned `document.pdf`, reports actual media type and optional Content-Length only when present, never passes PDF to w3m, and remains excluded from generic cache.
- **FR-004**: Define one shared resource boundary: decoded response bytes for generic HTML/text/PDF are capped by #49's configured PDF size policy (`WEBFETCH_PDF_MAX_BYTES`, default 10,485,760 bytes) and enforced during streaming before full materialization; invalid configured values fail loudly through the shared parser assertion (consistent with existing cache env validation; deliberate difference from #49/PR #56 fallback default recorded). Wire/encoded transfer is bounded by the same transferred stream/termination (no separate incompatible cap); extracted output is complete for every decoded-in-policy response with no separate byte cap and no silent truncation or slicing (20,000 tokens remain solely presentation threshold selecting inline vs saved full file). Exceeding the decoded cap terminates transfer, cleans up owned files, returns observable resource rejection naming `WEBFETCH_PDF_MAX_BYTES` and the configured byte value, and does not publish/cache a complete result. A genuine extractor process failure returns observable failure with cleanup/no cache.
- **FR-005**: Transport completion and extractor success MUST be jointly necessary for publishing/caching a complete result. Curl exit status, transfer completion (including declared Content-Length satisfaction), cancellation/abort, and extractor exit status all count; a failed/partial/cancelled response never produces complete success output or cache entry. Deliberate browser fallback policy must not relabel partial generic response complete.
- **FR-006**: Preserve existing configured proxy/no-proxy behavior, deadlines, nonzero transport/extractor error behavior, actual HTTP error bodies vs transport failure distinction, arXiv 429/503 diagnostics and fallback source URL, source URL/report contracts, generic cache TTL/key/refresh, binary cache exclusion, oversized-content file reporting, and existing public tool entry points.
- **FR-007**: Remove `fetchHttpMetadata`, its human-header parser, the shell pipeline in `fetchWebContentWithW3M`, and second retrieval in `downloadPdfToTemp`; leave no permanent compatibility transport, re-fetching extractor, or duplicate generic network path. Keep domain handlers and intentional browser/media handlers separate; #51 uses same owner, #48/#49 extend rather than replace. README MUST document the curl `>= 7.84.0` structured-output requirement, observed provenance (rack/local curl 8.5.0; repository CI uses unpinned `ubuntu-latest` system curl), and the generic `WEBFETCH_PDF_MAX_BYTES` decoded-byte cap meaning.
- **FR-008**: Focused tests MUST use controlled loopback HTTP fixtures and public `webfetch` entry points covering HEAD/GET disagreement, redirect with compressed content, HTML relative links/Unicode, PDF exact bytes/metadata/no w3m, gzip encoded below/decoded above cap, oversized unknown-length, partial transfer before Content-Length, cancellation after headers, artifact/cache cleanup, subsequent full fetch, and both inline threshold sides. Preserved public-webfetch behavior MUST remain exercised: proxy/no-proxy env behavior and existing deadline arguments, extractor nonzero failure cleanup/no cache, arXiv 429/503 diagnostics and fallback source URL, complete HTTP error body vs transport failure distinction, generic cache TTL/key/refresh, binary cache exclusion, and oversized-content file reporting (existing entry-point tests must remain passing or be updated to the same behavior).

### Key Entities

- **GenericHttpResponse**: single transfer result carrying response status, media type, optional actual Content-Length header, effective URL, owned body artifact path/bytes, and transfer completion/cancellation state.
- **Shared resource limit**: `WEBFETCH_PDF_MAX_BYTES` (default 10,485,760 bytes) decoded-byte cap at transport/extraction boundary.
- **Presentation threshold**: `WEBFETCH_INLINE_TOKEN_LIMIT` (20,000 tokens) controlling inline vs saved full report only.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Loopback HEAD/GET-disagreement and redirect/compressed fixtures prove one GET response supplies both classification and body bytes; HEAD distinct response is not used.
- **SC-002**: HTML/text output remains equivalent for relative links, Unicode and compressed responses; PDF returns exact response bytes and report fields without w3m.
- **SC-003**: Gzip decoded-over-cap and unknown-length oversized fixtures fail observably before full materialization, clean owned artifacts and create no cache entry; in-policy both sides of inline threshold remain complete (inline or full saved file).
- **SC-004**: Early disconnect before declared Content-Length and post-header cancellation produce no complete success or cache entry (HTML and PDF paths); subsequent normal fetch gets complete body.
- **SC-005**: Listed duplicate functions/pipelines are absent; focused tests pass without broad suite/Docker/Lean builds. Separate typecheck (`bunx tsc --noEmit`/`just typecheck`) is blocked by harness safety net and recorded as unverified gap (not claimed passing).

## Assumptions

- #49's configured PDF size policy is represented by `WEBFETCH_PDF_MAX_BYTES` with default 10,485,760 bytes (as in PR #56); this feature reuses that name/default as the shared decoded-byte cap instead of adding a second incompatible limit.
- curl is present as deployment dependency (observed 8.5.0 locally), supports structured `-w` fields chosen here, and already owns proxy/SOCKS behavior; no user proxy reconfiguration or second transport is required.
- The 20,000-token inline threshold remains exactly a presentation threshold; in-policy results remain complete.
