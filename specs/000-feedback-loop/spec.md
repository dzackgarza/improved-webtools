# Feature Specification: Development feedback loop

**Feature Branch**: `000-feedback-loop`
**Created**: 2026-12-12
**Status**: Draft (records the measured current state; unmet requirements are marked)
**Input**: Global Spec Kit constitution defaults (feedback-loop spec, test tiers,
feedback cadence, timing history) applied to this repository's `Justfile`,
`package.json` and workflows.

This is the one specification of how a change to improved-webtools is
exercised while it is being made, and the only one that states timing.

## Current state (measured at c62b882)

| Recipe | Visibility | What it runs |
| --- | --- | --- |
| `test-file file case=""` | public | `ai-test-focus --runner bun --file <file> [--case <case>]` |
| `test` | private | `bun test` (all `*.test.ts` under `tests/`) |
| `typecheck` | private | `bunx tsc --noEmit` |
| `mcp-test` | private | `cd mcp-server && uv run pytest` |
| `check` | private | `typecheck`, `test`, `mcp-test` |
| `install`, `install-ts`, `install-mcp` | private | `bun install`; `uv sync --dev` in `mcp-server` |
| `test-commit` | private | central `bun.just test-commit`: syntax checks of staged files |
| `test-push` | private | central `bun.just test-push`: syntax checks of outgoing files |
| `test-ci` | private | central `bun.just test-ci` (`ci-triage.py bun`) |
| `reddit-live-verify`, `youtube-live-verify` | private | live proofs against Arctic Shift and YouTube |

`package.json` `test` additionally runs `opencode --version`, `bun test`
with lcov coverage, and the debug-alias proof
(`tests/integration/webtools-plugin-debug.verify.ts` under
`IMPROVED_WEBTOOLS_DEBUG_MODE=1`), which `bun test` alone does not collect
because its name does not end in `.test.ts`.

Workflows: `mcp-package.yml` runs the MCP cache wire contract on pull
requests only; `publish.yml` runs `bun test` on a published release;
`ambient.yml` runs the central scheduled audit daily at 07:00 UTC. No workflow
runs the test suite on a push to `main`.

## User Scenarios & Testing

### User Story 1 - Exercise one behavior while editing (Priority: P1)

A contributor changing one route runs the file that covers it and gets a
pass/fail answer with a log, without network access.

**Independent Test**: `just test-file tests/unit/webfetch-handlers/handlers.test.ts
"normalizes arxiv IDs across supported URL shapes"` runs one case.

**Acceptance Scenarios**:

1. **Given** installed dependencies, **When** the contributor runs
   `just test-file <file> [case]`, **Then** only that file or case runs and
   the result and log location are reported.
2. **Given** a focused run, **When** it exceeds the shared focused bound,
   **Then** it is stopped and reported as a timeout.

### User Story 2 - Hooks gate only what is leaving (Priority: P1)

**Independent Test**: stage a TypeScript file with a syntax error and run
`just test-commit`; the commit tier rejects it naming the file.

### User Story 3 - The complete suite runs at a declared boundary (Priority: P1)

**Independent Test**: push a commit to `main` that breaks a unit test; a
workflow run on that commit fails.

## Requirements

- **FR-001**: A public focused recipe MUST run one file or case through the
  shared focused runner. *Current state: met (`test-file`).*
- **FR-002**: Unit tests MUST run offline, from recorded fixtures.
  *Current state: met for `tests/unit/`, which replaces `fetch` and
  `Bun.spawn` and uses loopback `Bun.serve` servers and fixtures under
  `tests/fixtures/real/`; `tests/integration/` needs the `opencode-ai`
  executable.*
- **FR-003**: `test-commit` and `test-push` MUST check only staged and
  outgoing files and MUST NOT install, build or run the suite. *Current state:
  met; the `test-push` doc text, which said it ran the full suite, was
  corrected.*
- **FR-004**: Live proofs (`reddit-live-verify`, `youtube-live-verify`) MUST
  stay on demand, out of focused runs, hooks and CI. *Current state: met.*
- **FR-005**: The complete suite (unit, integration, debug-alias proof, MCP
  tests) MUST run at a declared CI boundary for every change to `main`.
  *Current state: not met. The workflow that ran QC on pull requests was
  removed (186337d); work lands directly on `main`, where no workflow runs
  the suite. The debug-alias proof runs only through `package.json` `test`,
  which no recipe or workflow calls.*
- **FR-006**: Timing history of focused runs and hooks MUST be kept where the
  global default says it ships with the repository. *Current state: not met;
  the shared runner keeps logs and hook timing under the Git common directory,
  out of Git. The conflict between the global default and the central
  implementation is
  [dzackgarza/ai#84](https://github.com/dzackgarza/ai/issues/84).*

## Success Criteria

- **SC-001**: Any one test file or case runs offline with a single public
  command.
- **SC-002**: No hook runs the suite or an install.
- **SC-003**: A regression pushed to `main` fails a workflow run (not met
  while FR-005 is not met).

## Assumptions

- `uvx`, `yt-dlp`, Whisper, `gh` and `w3m` are needed only by live proofs and
  by the routes that call them; unit tests replace them with recorded output.
