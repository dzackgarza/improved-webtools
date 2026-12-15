# Requirements Quality Checklist: One validated arXiv Atom/YAML record

- [ ] CHK001 Are all Atom fields (affiliation-bearing authors, explicit `arxiv:primary_category`, categories, title, abstract, dates, DOI, journal_ref) specified with once-decoded entity semantics? [Completeness, Clarity]
- [ ] CHK002 Is the single persisted Zod schema field inventory (including paths, sizes, status, timestamps, notes, optional conversion paths and optional provenance) complete and consistent with snake_case layout? [Completeness, Consistency]
- [ ] CHK003 Are legacy schema-valid repair behavior, derivative regeneration, preserved PDF/source bytes and zero-network subsequent hit acceptance stated without discarding artifacts? [Coverage, Measurability]
- [ ] CHK004 Is the explicit metadata-only repair boundary stated for missing/malformed/schema-invalid metadata, artifact-less failure, EISDIR/read errors and full refresh? [Edge Cases, Ambiguity]
- [ ] CHK005 Are default malformed-cache rejection, missing-metadata default build, existing build/hit/refresh contracts and public tool/MCP documentation requirements consistent? [Consistency, Acceptance Criteria]
