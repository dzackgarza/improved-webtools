
ai_review_ci_schema_version := "1"
ai_review_ci_profile := "bun"
ai_review_ci_ref := "main"
ai_review_ci_release_channel := "main"
ai_review_ci_workflow_template_version := "1"
ai_review_ci_local_delegation := "global-justfile"
ai_review_ci_default_branch := "main"

[doc("List available recipes.")]
[private]
default:
    @just --list

[doc("Run commit-tier Bun and TypeScript QC.")]
[private]
test-commit:
    @just -f ~/ai-review-ci/justfiles/bun.just -d . test-commit

[doc("Run push-tier QC: central syntax checks of outgoing files (invoked by pre-push).")]
[private]
test-push:
    @just -f ~/ai-review-ci/justfiles/bun.just -d . test-push

[doc("Provision the documented HTML-rendering dependencies on Ubuntu CI runners.")]
[private]
ci-provision-webfetch:
    sudo apt-get update
    sudo apt-get install -y --no-install-recommends w3m pandoc

[doc("Run CI acceptance QC.")]
[private]
test-ci:
    @just -f ~/ai-review-ci/justfiles/bun.just -d . test-ci

[doc("Set up npm trusted publishing manually.")]
[private]
setup-npm-trust:
    npm trust github --repository dzackgarza/{{file_stem(justfile_directory())}} --file publish.yml

[doc("Publish from a local machine with 2FA.")]
[private]
publish:
    npm publish

[doc("Install all project dependencies.")]
[private]
install: install-ts install-mcp

[doc("Install TypeScript dependencies.")]
[private]
install-ts:
  bun install

[doc("Install MCP server dependencies.")]
[private]
install-mcp:
  cd mcp-server && uv sync --dev

[doc("Check TypeScript types.")]
[private]
typecheck:
  bunx tsc --noEmit

[doc("Run TypeScript tests.")]
[private]
test:
  bun test

[doc("Run MCP server tests.")]
[private]
mcp-test:
  cd mcp-server && uv run pytest

[doc("Run local type and test checks.")]
[private]
check: typecheck test mcp-test

[doc("Verify the live Reddit handler.")]
[private]
reddit-live-verify:
  bun scripts/verify-reddit-live.ts

[doc("Verify the live YouTube handler.")]
[private]
youtube-live-verify:
  bun scripts/verify-youtube-live.ts

[doc("Run the scheduled whole-tree audit (semgrep and debt scans) through the central implementation.")]
[private]
ambient:
    @just -f ~/ai-review-ci/justfiles/bun.just -d . ambient

[doc("Run one test file or an exact case in that file.")]
test-file file case="":
    @ai-test-focus --runner bun --file {{quote(file)}} {{if case == "" { "" } else { "--case " + quote(case) }}}
