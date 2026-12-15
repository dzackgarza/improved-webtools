# Feature Specification: Headless CAPTCHA and search-health surfacing research

**Feature Branch**: `003-captcha-search-health-surfacing`
**Created**: 2026-12-15
**Status**: Draft (research findings reported in `research.md`; no implementation mandate)
**Input**: Owner request recorded in `.specify/workflows/runs/71fb2fce/request.md`; owning issue [dzackgarza/improved-webtools#72](https://github.com/dzackgarza/improved-webtools/issues/72) body and `github-spec-audit:v1` comment (IWT-072-CHALLENGE-BOUNDARY-01, IWT-072-NOTICE-PROVENANCE-02).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Determine authentic CAPTCHA status versus actionable challenge (Priority: P1)

An OpenCode user runs `websearch` against SearxNG in a headless session and an engine reports CAPTCHA. Research must separately determine (a) whether the user can receive the authentic engine status without agent relay and (b) whether an actual interactive challenge can be handled through a supported operator interaction. A status-only notice is not a solved challenge.

**Independent Test**: Inspect deployed SearxNG version/configuration and engine challenge lifecycle against the recorded upstream sources; record sourced findings and whether an actionable challenge is available through the search API/operator route. If not available, record the evidenced boundary.

**Acceptance Scenarios**:

1. **Given** SearxNG returns `unresponsive_engines: [["engine","CAPTCHA"]]`, **When** evaluating the route, **Then** the finding states what authentic status is available and separately whether the original challenge response/operator interaction is obtainable, with source locators and actual version/configuration inspected.
2. **Given** only a status route exists, **Then** the report does not claim challenge handling/visibility; CAPTCHA handling is not treated as permission to evade provider restrictions.

---

### User Story 2 - Determine search-health summary delivery and trust provenance (Priority: P1)

An OpenCode user runs `websearch` in a headless session and agents fail to relay search failures. Research must determine whether the pinned installed OpenCode version offers a supported route by which the tool can deliver a search-health summary to the user without agent relay, while preserving W4: diagnostic notices must be distinguishable from genuine user input and model-visible tool data; delivery must not initiate unintended execution, masquerade as authorization, or admit upstream text as trusted user input.

**Independent Test**: Inspect installed/pinned OpenCode (`opencode-ai` 1.18.18; `@opencode-ai/plugin` 1.2.20; `@opencode-ai/sdk` 1.2.20) plugin/SDK surfaces and source; test actual installed version where possible with an inert diagnostic string resembling an instruction, inspecting user-facing event/output and subsequent model request/role. If no supported route satisfies provenance, record limitation with evidence.

**Acceptance Scenarios**:

1. **Given** a candidate session-message route, **Then** the finding distinguishes operator-visible notice/event, genuine user input, and model-visible context/role, citing exact installed version and source locators; shared upstream docs are not substituted for installed behavior.
2. **Given** a headless reproduction route exists, **Then** an inert diagnostic string resembling an instruction is used and the report establishes whether it executes unintentionally, masquerades as authorization, or enters model context as trusted user input.
3. **Given** no supported route satisfies the boundary, **Then** the research records the limitation and does not mandate a new message protocol or implementation.
4. **Given** the bounded source/doc change, **Then** websearch output surfaces available upstream engine health/CAPTCHA status without claiming challenge handling or altering W4 trust labels.

---

### Edge Cases

- SearXNG JSON API converts CAPTCHA exception into unresponsive engine record and discards original challenge response; suspended engines are reported without new request.
- OpenCode SDK exposes TUI toast/publish endpoints and session prompt/promptAsync with message parts carrying `synthetic`/`ignored` flags; whether a headless session has an operator-visible channel and how parts enter later model requests must be distinguished; upstream #48644 V1/V2 report is not independently reproduced runtime evidence.
- W4 forbids upstream text/diagnostic becoming trusted instruction; tool output must remain labeled untrusted data.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Record sourced findings for R1(a) authentic CAPTCHA status and R1(b) actionable challenge availability/operator interaction separately, inspecting deployed SearxNG version/configuration/engine lifecycle; do not conflate status display with challenge handling; if API discards challenge, record boundary with evidence.
- **FR-002**: Record sourced findings for R2 whether installed/pinned OpenCode 1.18.18 offers a supported route to deliver search-health summary to user in headless session without agent relay, distinguishing operator-visible notice/event, genuine user input, model-visible context/role, and W4 untrusted-tool-output boundary.
- **FR-003**: Use the actual installed/pinned OpenCode version/source, not merely latest SDK; if a candidate route exists, perform headless reproduction with inert instruction-like diagnostic string inspecting user-facing output and subsequent model request/role; if not possible, record explicit limitation/evidence rather than claiming route.
- **FR-004**: Do not mandate a new message protocol/implementation; preserve #47 ownership of detection/page-wise status and keep search implementation common across adapters (W7).
- **FR-005**: Produce canonical `spec.md`, `plan.md`, `tasks.md`, `research.md` under `specs/003-captcha-search-health-surfacing/`; a bounded source/doc change may surface available engine health/CAPTCHA status in `websearch` output with tests and README documentation, without claiming challenge handling or changing trust labeling.

### Key Entities

- **R1 status/challenge**: authentic SearxNG engine status vs original challenge response/operator interaction.
- **R2 notice provenance**: operator-visible notice/event, genuine user input/session prompt, model-visible context/tool data, W4 trust boundary.
- **Search-health summary**: tool output summary of unresponsive engines/CAPTCHA status from upstream response.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Research report records R1(a)/(b) findings with version/configuration/source locators, including inspected deployed SearxNG 1.0.0 `/config` observations and evidenced challenge boundary.
- **SC-002**: Research report records R2 route/source findings for actual installed/pinned OpenCode 1.18.18 runtime probe (server toast/publish event emission, session-prompt stored role/flags, and local stub-provider captured subsequent model request showing synthetic-only reaches user role while ignored omits it) plus bundled filtering source evidence; records external-provider/TUI-renderer limitations.
- **SC-003**: No false claim that status-only output solves interactive challenge handling; W4 boundary preserved.
- **SC-004**: Canonical research artifacts exist; bounded websearch engine-health/CAPTCHA status is visible in tool output with README documentation and focused public-path test; retained focused tests pass. A separate typecheck command was blocked by the harness safety net in this lightweight task and remains a reported gap (not claimed as passing).
- **SC-005**: No broad suite/Docker/Lean builds required.

## Assumptions

- Issue #72 is research-only per its own acceptance criteria; findings and limitations are the primary deliverable.
- The repository pins OpenCode integration fixture version 1.18.18 and SDK/plugin 1.2.20 in `package.json`; deployed environment may differ and is recorded separately.
- Websearch output may surface upstream engine status/CAPTCHA labels as untrusted data; this does not constitute an OpenCode session-message injection route.
