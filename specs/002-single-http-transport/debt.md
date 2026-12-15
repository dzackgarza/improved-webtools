# Debt: 002-single-http-transport

| ID | Source | Location | Debt | Owner |
| --- | --- | --- | --- | --- |
| P-03 | Constitution ARCH/README Architecture map | ARCHITECTURE.md; docs/architecture/model.c4; docs/architecture/model.json; docs/architecture/README.md; docs/architecture/source-files.csv | Source-derived architecture map still records removed generic shell entrypoints; update/regenerate map separately so pinned source-derived docs remain truthful | Follow-up docs/architecture update after commit (blocked: LikeC4 1.61.1 not installed and no committed target revision yet) |
| AUD-D1 | test-guidelines check 4 | spec.md SC-005; work.md | `bunx tsc --noEmit`/`just typecheck` blocked by harness safety net; recorded unverified gap, not claimed passing | Follow-up typecheck/CI boundary |
| AUD-D2 | POLICY.NO_MOCK_PROOF | tests/unit/searxng-search.test.ts | arXiv 429/503/fallback and forced w3m failure use controlled command doubles because external arXiv/forced failure unavailable offline; primary transport uses real loopback curl/w3m; proof limitation recorded | Accepted offline proof limitation reflected in plan |
| AUD-F01 | IWT-071-DECODED-BUDGET-01 streaming-before-materialization proof | tests/unit/searxng-search.test.ts; src/index.ts | Slow unknown-length stream test observes early abort, but gzip decoded-over-cap test observes failure/cleanup/no-cache only, not early termination before materialization; 5ms stat poll + post-exit check implementation noted; uncertainty recorded | Accepted bounded proof uncertainty for gzip fixture |
