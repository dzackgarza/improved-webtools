# Implementation Plan: Headless CAPTCHA and search-health surfacing research

**Branch**: `003-captcha-search-health-surfacing` | **Date**: 2026-12-15 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/003-captcha-search-health-surfacing/spec.md`

## Summary

Record sourced research findings for the two #72 questions (actionable CAPTCHA
challenge boundary; headless search-health notice provenance) and land the
bounded, consistent tool-output change that surfaces upstream unresponsive
engine/CAPTCHA status as untrusted search-health data, with README documentation
and a focused public-path test. No new message protocol or CAPTCHA-handling
implementation is mandated.

## Technical Context

**Language/Version**: Bun/TypeScript (existing repository runtime), OpenCode plugin/SDK pinned versions `opencode-ai@1.18.18`, `@opencode-ai/plugin@1.2.20`, `@opencode-ai/sdk@1.2.20`.

**Primary Dependencies**: existing `zod` search response schema; SearXNG JSON response `unresponsive_engines`; existing tool output formatting; no new dependencies.

**Storage**: N/A (transient search results; no new storage service).

**Testing**: Focused Bun test in `tests/unit/searxng-search.test.ts` using loopback `Bun.serve` and recorded fixture `tests/fixtures/real/searxng/openai-news-site-example-page1.json`; `bunx tsc --noEmit` as type check. No broad suite/Docker/Lean runs.

**Target Platform**: OpenCode plugin runtime (Bun/TypeScript).

**Project Type**: Single project plugin + MCP wrapper.

**Performance Goals**: N/A; no new timing/perf obligation stated.

**Constraints**: Preserve W4 untrusted tool-output boundary; distinguish authentic status from actionable challenge; distinguish operator-visible notice, genuine user input and model-visible context; do not mandate new message protocol; do not claim headless reproduction not performed.

**Scale/Scope**: Research artifacts under `specs/003-captcha-search-health-surfacing/`; bounded changes to `src/index.ts`, `tests/unit/searxng-search.test.ts`, `README.md`.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

- W4 tool output labeled and grants no authority: PASS — search-health section is inside `Search results (untrusted data)` and labeled untrusted upstream report; no instruction authority or challenge handling claim.
- W5 search reports only what SearxNG response contains: PASS — render actual `unresponsive_engines` tuples, aggregate unique entries across fetched pages; no invented statuses/totals.
- W6/W7/W9: PASS — no second implementation, no domain handler change, evidence recorded honestly with versions/limits.

## Project Structure

### Documentation (this feature)

```text
specs/003-captcha-search-health-surfacing/
├── spec.md
├── plan.md
├── research.md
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

**Structure Decision**: Single-project existing layout; research findings and
bounded source/doc changes only.

## Research and Design decisions

- Research findings live in `research.md` with exact versions, SDK type locators,
  SearXNG upstream sources from the issue and explicit unverified limitations.
- Output section is labeled `Search health (untrusted upstream report):` listing
  `- <engine>: <error>` entries and a `CAPTCHA reported by: ...` line when an
  upstream error matches CAPTCHA; text states operator action is required and
  coverage may be incomplete, without offering or claiming challenge handling.
- Search pagination collects unique `unresponsive_engines` tuples across fetched
  pages so health summary reflects every page requested (compatible with #47's
  page-wise status ownership; no limiter/retry batching added here).
- README documents the new summary and its boundary.

## Complexity Tracking

No constitution violations; no new machinery beyond existing formatter/test/doc.
