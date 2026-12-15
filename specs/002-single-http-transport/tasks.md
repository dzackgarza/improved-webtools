# Tasks for [dzackgarza/improved-webtools#71](https://github.com/dzackgarza/improved-webtools/issues/71)

<!-- itree-task-document:v1:start -->
### Unit 1: T001
Paths: src/index.ts, tests/unit/searxng-search.test.ts, README.md
- [ ] T001 id = "T001"
    order = 0
    prerequisites = []
    requirements = ["FR-001", "FR-002", "FR-003", "FR-004", "FR-005", "FR-006", "FR-007", "FR-008"]
    evidence = {"pending":"focused loopback transport tests and typecheck for single GET ownership, PDF/text equivalence, decoded cap streaming, partial/cancel completion failure, cleanup/no-cache and preserved routes"}
    goals = []
    description = "Replace generic curl HEAD/header parser/shell pipeline/second download with one direct-argv curl GET response owner (structured write-out metadata + owned decoded body artifact), shared WEBFETCH_PDF_MAX_BYTES streaming cap, w3m stdin for HTML/text, exact PDF artifact, joint transfer/extractor completeness, cleanup/no-cache on failure, README curl/cap documents and focused loopback tests"
    acceptance = "Focused tests in tests/unit/searxng-search.test.ts pass through public webfetch for: HEAD/GET disagreement using one GET (no HEAD request); redirect with compressed HTML relative links/Unicode and requested Source URL; proxy/no-proxy env behavior and existing 30s curl deadline args preserved; complete HTTP 404/500 error body distinguished from nonzero curl/partial failure; arXiv 429/503 diagnostics and distinct fallback Source URL; PDF exact bytes as document.pdf with actual media type/optional actual Content-Length, no w3m and binary cache exclusion; in-policy HTML below/above 20,000-token inline threshold complete inline or full saved file; gzip encoded below but decoded above WEBFETCH_PDF_MAX_BYTES aborts streaming with observable WEBFETCH_PDF_MAX_BYTES-and-configured-bytes failure, cleanup and no cache; oversized unknown-length stream aborts while server still has data (observe sent < total), cleanup and no cache; early disconnect before Content-Length and post-header cancellation produce no complete success/cache (HTML and PDF), cleanup, and subsequent fetch gets full body; extractor nonzero failure observable with cleanup and no cache; generic cache key/TTL/refresh and oversized-content file reporting preserved; all existing shell-curl-mock tests updated to single-GET fixtures; fetchHttpMetadata/raw-header parser/fetchWebContentWithW3M shell pipeline/downloadPdfToTemp second retrieval absent; README documents curl >=7.84.0, rack/local 8.5.0 and unpinned ubuntu-latest CI provenance, and generic WEBFETCH_PDF_MAX_BYTES default 10,485,760 decoded-byte cap; focused checks pass"
<!-- itree-task-document:v1:end -->
