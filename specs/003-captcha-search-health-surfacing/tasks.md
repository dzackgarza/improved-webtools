# Tasks: Headless CAPTCHA and search-health surfacing research

**Input**: Design documents from `specs/003-captcha-search-health-surfacing/`

**Prerequisites**: `spec.md`, `plan.md`, `research.md`

## Research and bounded output tasks

- [x] T001 Inspect pinned OpenCode/plugin/SDK sources and SearXNG recorded sources; write sourced R1(a)/(b) and R2 findings with explicit limitations in `specs/003-captcha-search-health-surfacing/research.md`.
- [x] T002 Render untrusted upstream engine health/CAPTCHA summary in `src/index.ts` and aggregate unique engine statuses across fetched pages.
- [x] T003 Add focused public-path loopback test in `tests/unit/searxng-search.test.ts` asserting search-health/CAPTCHA summary output.
- [x] T004 Document search-health/CAPTCHA status boundary in `README.md`.
- [x] T005 Run focused public-path test (`just test-file tests/unit/searxng-search.test.ts`) and record actual results/limitations; record that separate `bunx tsc --noEmit`/`just typecheck` was blocked by harness safety net (gap, not claimed passing).

## Verification result

- Research report records R1(a)/(b), R2, deployed SearxNG 1.0.0 config probe, installed OpenCode 1.18.18 runtime probe, bundled model-part conversion source evidence, and unverified live external-model/TUI limitation.
- Retained focused logs (current snapshot): `tests/unit/searxng-search.test.ts` 26 pass / 125 expect calls / 2.91s (`run-l3es6rdc`, includes #71 proxy/deadline test); #72 audit snapshot was 25 pass / 116 expect (`run-3ar9hcft`). Handler suite `tests/unit/webfetch-handlers/handlers.test.ts` 23 pass / 190 expect calls / 0.62s (`run-v0t1hah5`; audit snapshot `run-b5uyf13n`).
- Bounded output summary implemented and documented; no challenge handling or new message protocol claimed; typecheck blocked and recorded as gap.
