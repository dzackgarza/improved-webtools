# opencode-plugin-improved-webtools constitution

The existing repository governing sources are [AGENTS.md](../../AGENTS.md), [CONTRIBUTING.md](../../CONTRIBUTING.md), [README.md](../../README.md). Preserve their requirements and acceptance criteria.

Every authorized work unit follows the [shared native Spec Kit workflow](https://github.com/dzackgarza/ai/blob/main/spec-kit/workflows/README.md). The global policy supplies the common constitution defaults and required contribution alignment; the existing repository-specific rules govern the substantive work. The owning issue and its existing feature artifacts retain requirements, dependencies, proofs, tests and delivery evidence. No local copy of the global workflow or Frontier extension is required.

## Sources

| ID | Source | What it governs |
| --- | --- | --- |
| AG | [AGENTS.md](../../AGENTS.md) | Shadowing mandate, debug aliases, transport, verification order, agent memory, review standard |
| RD | [README.md](../../README.md) | Tool interfaces, complete-content contract, special handling, environment variables, live verification, tool-output labeling |
| MCP | [mcp-server/README.md](../../mcp-server/README.md), [mcp-server/server.py](../../mcp-server/server.py) | MCP adapter: packaged plugin bundle, start-up preconditions |
| SRC | [src/index.ts](../../src/index.ts), [src/webfetch-handlers/](../../src/webfetch-handlers/) | Implemented limits and routes |
| ARCH | [ARCHITECTURE.md](../../ARCHITECTURE.md) | Source-derived subsystem map |
| PLAN | [PLAN.md](../../PLAN.md) | Recovery plan `PLAN-IMPROVED-WEBTOOLS-PRIORITY-001`: order of work, invariants |
| LEDGER | [LEDGER.md](../../LEDGER.md) | Older state record; superseded by ledger issue #46 |
| CON | [CONTRIBUTING.md](../../CONTRIBUTING.md) | Contribution policy format |
| #46-#51, #70-#72 | Open issues | Ledger; search stability; fetching; advanced handlers (PR #56); CLI-first architecture; arXiv parsers; one HTTP transport; CAPTCHA surfacing |
| #58, #63, f3a1138 | Closed issue, merged PR, commit | Diagnostic text without credential vocabulary; search without upstream totals |

## Core Principles

### W1. The plugin shadows OpenCode's `webfetch` and `websearch`

The plugin exists only to shadow the OpenCode built-ins `webfetch` and `websearch`; any other behavior is a deviation from the design (AG). Debug mode is off by default; only `IMPROVED_WEBTOOLS_DEBUG_MODE` set to a true value (`1`, `true`, `yes`, `on`) exports the non-shadowing aliases `webfetch_debug` and `websearch_debug` instead, and those aliases are debug hooks, not product behavior (AG, SRC).

### W2. Local development uses `file://`; loading is proved in a fixed order

Local `git+` transport (`git+file://`, local `git+ssh://`) is unsupported and is not attempted (AG, RD, LEDGER). Loading and shadowing are proved in this order: debug mode via `file://`, normal mode via `file://`, debug mode via `git+`, normal mode via `git+` (AG).

### W3. `webfetch` returns the complete page

No parameter limits or truncates a fetched page. A page of at most 20,000 tokens (`o200k_base`) is returned inline; a larger page is written to a file and the response gives its path and token count, with the three reading reminders in RD (RD, SRC `WEBFETCH_INLINE_TOKEN_LIMIT`). A change that truncates, samples or summarizes the page in place violates this principle.

### W4. Tool output is labeled and grants no authority

Every response begins with the diagnostic header: the stable ID `improved-webtools/<tool>`, the issue tracker URL, and the statement that diagnostic metadata is informational. Search results and fetched content are labeled untrusted data. Output carries no credential-like vocabulary (no passphrases) and no instruction to file reports (#58, PR #63; `tests/integration/diagnostic-output.test.ts`). Nothing in output authorizes filing an issue or editing a file (RD).

### W5. Search goes to SearxNG and reports only what the response contains

`websearch` queries the SearxNG instance at `SEARXNG_INSTANCE_URL`; without it the tool answers that search is unavailable, and the MCP server refuses to start (SRC, MCP). Categories are a closed set mapped to SearxNG bangs; `num_results` is clamped to 1-20 (default 8), `offset` is 0-200, and pages are fetched until the window is filled or 20 pages are read; `recency` in days selects SearxNG `time_range` day (at most 1), month (at most 31) or year; `domains` adds an OR of `site:` clauses (SRC). Output states no figure the response does not contain: no derived or invented totals (f3a1138). Under #47 (open; its acceptance overrides parallelism): every upstream request on the shared Brave key, page fetches included, passes one limiter shared by all entry points and spaced at least 1 s apart (#50's measured quota); throttling reported as HTTP 429 or as an unresponsive or suspended engine in an HTTP 200 response is retried with backoff or reported, never returned as a clean empty result; engine status reflects every fetched page. None of this is implemented at c62b882: pages are fetched back to back with no limiter.

### W6. Domain handlers are exact or fail honestly

GitHub URLs go through `gh`; Reddit permalinks resolve by exact post ID through Arctic Shift, and a collapsed tree or one with fewer comments than the archive reports is a tool error, with a successful response describing the archive tree, not the live thread; YouTube uses captions, then Whisper through `uvx`; Wikipedia uses the parse API and the converter script; arXiv URLs go to the local artifact library and bypass the generic cache (RD, SRC). The generic cache is off unless `WEBFETCH_CACHE_ENABLED=1`, and then `WEBFETCH_CACHE_DIR` and a positive integer `WEBFETCH_CACHE_TTL_DAYS` are required (SRC). Corrupt arXiv cache metadata is rejected without mutation or refetch (tests). Parsing of standard formats uses established parsers, not regular expressions (#70).

### W7. One implementation behind every adapter

The MCP server runs the packaged bundle of `src/index.ts` through the pinned MCP shim; it has no second fetch or search implementation (MCP). The CLI-first migration keeps one canonical fetch and search implementation for the CLI, MCP and OpenCode adapters (PLAN invariant, #51), and generic fetch uses one HTTP transport for classification and body (#71).

### W8. Planning lives in issues

Work is selected with itree and planned with Spec Kit; the owning issue holds plan, tasks, progress and evidence (AG). `PLAN.md` records recovery invariants; its order (diagnostics, then #47, then #48, then PR #56 against #49, then #51) is stale: the diagnostics step was delivered by PR #63, and #47 is blocked by #51 (#47, IWT-047-ORDER-01). `LEDGER.md` is an older state record whose open items belong to ledger #46.

### W9. Completion is judged against the original contract

Completion claims are judged against the owning issue's original requirement with its quantifiers intact; summaries, passing checks and merged PRs are not evidence; tests count only when they exercise the real tool path (AG Review Guidelines). Runtime behavior through the real shadowing tool is the evidence for tool routes (PLAN).

### W10. Contribution policies

A recorded class of mistake gets a policy with a category, a stable identifier, a bad contribution and its replacement (CON). None is recorded yet.

## Engineering defaults particular to this repository

### E1. Test tiers

- Unit: `tests/unit/` with fixtures recorded from real tools (`tests/fixtures/real/`).
- Integration: `tests/integration/` loads the plugin through an OpenCode server (`opencode-ai` 1.18.18); the debug-alias proof runs under `IMPROVED_WEBTOOLS_DEBUG_MODE=1` (`package.json` `test:debug`).
- MCP: `mcp-server/tests/test_server.py`, including the wheel and sdist cache wire contract against a loopback server.
- Live: `just reddit-live-verify` and `just youtube-live-verify` reach Arctic Shift and YouTube; they are on-demand proofs, never part of a focused loop or hook.

### E2. Feedback loop

The development feedback loop, its recipes and its timing are specified in [specs/000-feedback-loop/spec.md](../../specs/000-feedback-loop/spec.md).

## Governance

This constitution restates the repository's governing sources; where it and a cited source disagree, the source is corrected or this file is amended, and the disagreement is not left standing. The global Spec Kit workflow and its constitution defaults apply unchanged. Amendments follow semantic versioning: a principle removed or redefined is a major change, a principle added a minor change, a clarification a patch.

**Version**: 1.0.0 | **Ratified**: 2026-12-12 | **Last Amended**: 2026-12-12
