# Requirements Quality Checklist: One response-owning generic HTTP transport

- [ ] CHK001 Is single response ownership specified with one GET per logical retrieval, structured metadata, exact artifact consumption, and removal of HEAD/raw-header/shell/second-download paths? [Completeness, Consistency]
- [ ] CHK002 Are proxy/SOCKS constraint, curl version requirement/provenance (>=7.84.0; observed 8.5.0; CI unpinned) and Bun-fetch rejection justified and consistent? [Clarity, Dependencies]
- [ ] CHK003 Are wire, decoded-byte and extracted-output limits/units explicit, with streaming enforcement before materialization, cleanup/no-cache failure and 20,000-token presentation-only rule? [Measurability, Edge Cases]
- [ ] CHK004 Is transfer completeness (exit status, declared Content-Length/partial disconnect, cancellation, extractor success) jointly required for publish/cache, including HTML/text and PDF paths? [Coverage, Consistency]
- [ ] CHK005 Are preserved public-webfetch behavior (ordinary/fallback Source URL, HTTP error body vs transport failure, proxy/deadlines, cache TTL/key/refresh/binary exclusion, oversized file report, complete content) and domain/browser boundaries covered by public-entry-point tests? [Acceptance Criteria, Coverage]
