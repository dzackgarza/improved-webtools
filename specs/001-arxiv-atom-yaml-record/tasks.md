# Tasks for [dzackgarza/improved-webtools#70](https://github.com/dzackgarza/improved-webtools/issues/70)

<!-- itree-task-document:v1:start -->
### Unit 1: T001
Paths: package.json, bun.lock, src/webfetch-handlers/domains/arxiv.ts, tests/unit/webfetch-handlers/handlers.test.ts
Focused preparation: just install-ts
- [ ] T001 id = "T001"
    order = 0
    prerequisites = []
    requirements = ["FR-001", "FR-002", "FR-003", "FR-004", "FR-005", "FR-006", "FR-010"]
    evidence = {"pending":"focused handler tests and typecheck for fresh valid Atom fixture, schema/YAML round-trip, valid hit, refresh, malformed rejection and raw-TeX/Pandoc retention"}
    goals = []
    description = "Replace regex Atom extraction and bespoke YAML helpers with saxes namespace-aware parsing, yaml document parsing/serialization and one Zod-validated persisted arXiv record; derive report/BibTeX/summary from that record, preserve layout/build/hit/refresh contracts, and add focused public-path tests"
    acceptance = "just test-file tests/unit/webfetch-handlers/handlers.test.ts passes for valid Atom author/affiliation, explicit math.NT primary category, once-decoded entity title, DOI/journal_ref and matching metadata YAML/SUMMARY.md/.bib fields, parser_provenance current value and absent-legacy schema compatibility, YAML round-trip with extension fields/comments, preserved URL normalization/artifact layout, zero-network valid hit with timestamp update, explicit refresh removing stale source, raw-TeX fallback, optional Pandoc outputs and malformed/ill-typed/EISDIR non-mutating rejection; listed regex/YAML helpers are absent; separate typecheck recorded if available"

### Unit 2: T002
Paths: src/index.ts, src/webfetch-handlers/domains/arxiv.ts, mcp-server/server.py, mcp-server/README.md, tests/unit/webfetch-handlers/handlers.test.ts, tests/unit/searxng-search.test.ts, mcp-server/tests/test_server.py, README.md
- [ ] T002 id = "T002"
    order = 1
    prerequisites = ["T001"]
    requirements = ["FR-007", "FR-008", "FR-009", "FR-010"]
    evidence = {"pending":"focused handler/tool tests and typecheck for legacy metadata repair preserving PDF/source bytes without PDF/source requests, offline legacy failure, explicit repair_metadata route, non-arXiv rejection and full refresh"}
    goals = []
    description = "Add metadata-only legacy revalidation/repair on ordinary fetch and explicit webfetch repair_metadata argument (forwarded by MCP wrapper) for repairable malformed/schema-invalid/missing arXiv metadata with existing artifacts while preserving artifacts, default rejection contract and full refresh; document repair option/dependencies in README"
    acceptance = "Focused public fetch/cache tests pass: seeded schema-valid legacy record with wrong primary category/entity text and existing PDF/source/converted bytes is repaired via Atom-only request, updates metadata in place preserving unknown extension keys/comments, regenerates BibTeX/SUMMARY, preserves exact bytes and makes no PDF/source requests; second ordinary fetch is zero-network hit with corrected fields; unreachable Atom fails without mutation; default fetch with missing metadata.yaml and existing artifacts builds with status built; explicit repair_metadata repairs missing-metadata-with-artifacts/malformed/schema-invalid metadata preserving artifacts; artifact-less repair fails honestly without mutation; EISDIR/permission errors fail without mutation; non-arXiv repair_metadata rejects through focused public tests/unit/searxng-search.test.ts webfetch tool test; overwrite_cache true still rebuilds/refreshes; README+mcp-server/README document repair_metadata and MCP wrapper exposes/forwards it with mcp-server/tests/test_server.py schema assertion; existing searxng-search arxiv public-tool test remains passing; focused test files pass and separate typecheck recorded if available"
<!-- itree-task-document:v1:end -->
