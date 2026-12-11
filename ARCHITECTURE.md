# Architecture: Improved web tools

Inspected repository: `dzackgarza/improved-webtools`. Source revision: [`7d424949bfeb0d75cc67b662e98742df0dfcfa4c`](https://github.com/dzackgarza/improved-webtools/tree/7d424949bfeb0d75cc67b662e98742df0dfcfa4c). Inspection date: 2026-12-11.

Provides OpenCode websearch/webfetch tools backed by SearxNG, URL-specific extraction adapters and local command-line converters, plus a separately packaged FastMCP wrapper that invokes the same bundled plugin through Bun. Fetched content is returned inline or retained in local artifacts when too large.

Repository-owned plugin, domain adapters and Python packaging bridge. OpenCode, FastMCP, the pinned opencode-plugin-mcp-shim, search/content services and command-line converters remain external dependencies. The tree contains no vendored application fork.

This is a source-derived account of the implemented system. The source links are immutable. The model describes code structure and configured behavior; no application build, external service, or workload was executed for this documentation change.

## Navigation

- [Canonical LikeC4 model](docs/architecture/model.c4)
- [Generated diagrams and model navigation](docs/architecture/README.md)
- [Native JSON model](docs/architecture/model.json)
- [Tracked source ownership census](docs/architecture/source-files.csv)

## Entrypoints and composition

The npm module points to src/index.ts and exports ImprovedWebSearchPlugin. At initialization it registers webfetch/websearch, or debug aliases selected by IMPROVED_WEBTOOLS_DEBUG_MODE. Tool handlers publish metadata, request OpenCode permissions and report failures through the supplied client logger. [package.json](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/package.json); [src/index.ts:ImprovedWebSearchPlugin](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/src/index.ts)

The Python console entrypoint improved-webtools-mcp calls server.main, checks configured SearxNG reachability and starts FastMCP. Each MCP invocation serializes arguments and executes the packaged shared shim and plugin bundle with bun --no-deps run. [mcp-server/pyproject.toml](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/mcp-server/pyproject.toml); [mcp-server/server.py:main and _run_tool](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/mcp-server/server.py); [mcp-server/hatch_build.py](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/mcp-server/hatch_build.py)

## Subsystems and responsibilities

| Model element | Responsibility and owned state | Implementation |
| --- | --- | --- |
| `project.plugin` — OpenCode plugin surface | Constructs tool schemas, normal/debug identifiers, OpenCode permission/metadata integration and logging around the search/fetch workflows. | [src/index.ts](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/src/index.ts) |
| `project.search` — SearxNG query and result pipeline | Validates query/category/offset/limit, adds site restrictions and category bangs, maps recency to time ranges, requests result pages until the requested window is filled, validates response JSON and formats results/answers/suggestions/engine failures. State: Transient collected result pages; cancellation combines host abort and timeout. | [src/index.ts](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/src/index.ts) |
| `project.fetching` — URL fetching pipeline | Selects a specialized domain adapter or a generic HTTP/PDF path, passes results through optional cache and final output formatting, and preserves explicit source/route metadata. | [src/index.ts](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/src/index.ts) |
| `project.fetching.dispatch` — Protocol validation and route dispatch | Rejects invalid/non-HTTP(S) URLs, asks host permission, chooses Wikipedia/YouTube/Reddit/GitHub adapters or arXiv library handling, and falls back to generic curl/w3m text extraction or direct PDF download. | [src/index.ts](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/src/index.ts) |
| `project.fetching.cache` — Fetch-result cache and output artifacts | Stores URL-hashed JSON results when explicitly enabled, validates payloads/TTL and honors refresh. Excludes binary and arXiv-library results from generic caching. Counts report tokens, returns full content inline under the limit and writes the full report to /tmp otherwise. State: Configured cache directory with TTL JSON records; /tmp full text reports and downloaded PDFs are separate returned artifacts. | [src/index.ts](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/src/index.ts) |
| `project.fetching.commands` — Command execution and generic web/PDF adapter | Spawns commands with captured streams and a kill timeout. Uses shell-based curl HEAD/body requests and w3m text conversion, detects PDF content type, and downloads PDF responses to a temporary directory. | [src/index.ts](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/src/index.ts) |
| `project.domains` — Domain-specific extraction adapters | Owns URL normalization and service-specific source interpretation rather than treating every page as generic HTML. | [src/webfetch-handlers/domains/github.ts](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/src/webfetch-handlers/domains/github.ts); [src/webfetch-handlers/domains/arxiv.ts](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/src/webfetch-handlers/domains/arxiv.ts) |
| `project.domains.github` — GitHub CLI adapter | Parses repository URLs and builds gh argv for repository, file, commit, release, issue and pull-request views/lists, returning the command stdout and normalized source URL. | [src/webfetch-handlers/domains/github.ts](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/src/webfetch-handlers/domains/github.ts) |
| `project.domains.reddit` — Reddit archive-tree adapter | Extracts post identifiers, fetches Arctic Shift post and nested-comment payloads concurrently, validates schemas/post identity, renders the nested tree and raises a dedicated error when returned comments are fewer than the reported count. | [src/webfetch-handlers/domains/reddit.ts](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/src/webfetch-handlers/domains/reddit.ts) |
| `project.domains.wikipedia` — Wikipedia parse and conversion adapter | Resolves wiki/index.php titles, requests the MediaWiki parse API and forwards article HTML/title/URL through a uvx Python conversion command. The converter path is computed in index.ts; no implementation at that computed src/scripts path is tracked in this revision. State: Temporary HTML directory removed in finally. | [src/webfetch-handlers/domains/wikipedia.ts](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/src/webfetch-handlers/domains/wikipedia.ts); [src/index.ts](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/src/index.ts) |
| `project.domains.youtube` — YouTube transcript adapter | Normalizes video links, runs yt-dlp with optional cookie-file settings to discover/download English subtitles, strips VTT timing/markup, then attempts audio download and Whisper transcription when captions are unavailable. State: Temporary subtitle/audio/transcript directory removed on completion. | [src/webfetch-handlers/domains/youtube.ts](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/src/webfetch-handlers/domains/youtube.ts) |
| `project.domains.arxiv` — arXiv local-library workflow | Normalizes supported arXiv IDs/URLs and coordinates a persistent per-paper library rather than the generic response cache. | [src/webfetch-handlers/domains/arxiv.ts](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/src/webfetch-handlers/domains/arxiv.ts) |
| `project.domains.arxiv.records` — Metadata and persistent paper artifacts | Fetches API metadata, PDF and source payloads; emits YAML metadata, BibTeX and a summary; reuses a complete cache entry with last-access timestamp updates or removes/rebuilds the paper directory on refresh. State: WEBFETCH_ARXIV_LIBRARY_DIR or default user cache; per-paper PDF, archive, extracted source, summary, metadata, BibTeX and optional converted files. | [src/webfetch-handlers/domains/arxiv.ts](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/src/webfetch-handlers/domains/arxiv.ts) |
| `project.domains.arxiv.conversion` — Source archive extraction and TeX conversion | Lists tar entries, rejects absolute/traversing names, extracts validated archives or writes non-tar payload as TeX, searches for a main TeX file and attempts Pandoc Markdown/HTML conversion. | [src/webfetch-handlers/domains/arxiv.ts](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/src/webfetch-handlers/domains/arxiv.ts) |
| `project.mcp` — FastMCP adapter and bundled runtime packaging | Exposes annotated webfetch/websearch MCP tools and a startup health check; invokes a locked external shim/plugin bundle per call with a 30-second Python subprocess timeout. Hatch builds plugin and shim bundles from frozen production dependencies and includes them in the wheel. | [mcp-server/server.py](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/mcp-server/server.py); [mcp-server/hatch_build.py](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/mcp-server/hatch_build.py); [mcp-server/pyproject.toml](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/mcp-server/pyproject.toml) |
| `project.engineering` — Configuration, test and distribution tooling | Provides OpenCode plugin/MCP/debug configurations, Bun/Python tests and live verification scripts, TypeScript/package metadata, publishing workflows and Spec Kit development scripts. | [package.json](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/package.json); [mcp-server/package.json](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/mcp-server/package.json); [scripts/verify-youtube-live.ts](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/scripts/verify-youtube-live.ts) |

## Concrete execution and data flows

### Search request

OpenCode calls the registered search tool. It checks configured SearxNG/query input, asks host permission, applies category/domain/recency constraints, combines host cancellation with timeout and retrieves enough pages for the requested offset/limit. Validated responses are formatted as untrusted search content; the host client receives error logs when requests fail. [src/index.ts:websearchTool.execute](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/src/index.ts); [src/index.ts:buildQueryUrl and formatResults](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/src/index.ts)

### URL extraction and output state

The fetch handler validates HTTP(S), obtains host permission and selects the route. Generic pages use curl/w3m; PDFs are downloaded as files; specialized handlers return normalized source/route/content. Optional generic JSON caching is separate from arXiv persistent artifacts. The final report is token-counted, with full oversize content written to a returned /tmp path. [src/index.ts:webfetch execute](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/src/index.ts); [src/index.ts:readWebFetchCache and writeWebFetchCache](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/src/index.ts); [src/index.ts:formatWebFetchOutput](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/src/index.ts)

### arXiv library assembly

The arXiv route normalizes an identifier and resolves its paper directory. A complete existing record updates last-access metadata; refresh removes and reconstructs it. Assembly fetches metadata/PDF/source, validates archive entry names, extracts or stores raw TeX, attempts two Pandoc conversions and records metadata, BibTeX and a summary linking actual artifact paths. [src/webfetch-handlers/domains/arxiv.ts:fetchArxivLibraryContent](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/src/webfetch-handlers/domains/arxiv.ts); [src/webfetch-handlers/domains/arxiv.ts:ensureArxivArtifacts](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/src/webfetch-handlers/domains/arxiv.ts); [src/webfetch-handlers/domains/arxiv.ts:maybeExtractSourceArchive](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/src/webfetch-handlers/domains/arxiv.ts)

### MCP packaging and invocation

The Hatch hook stages frozen plugin and shim dependencies, bundles both as Bun targets and includes the runtime JavaScript in the wheel. The Python entrypoint checks SearxNG, then FastMCP tool calls invoke that bundle in a new Bun subprocess and relay stdout. The external shared shim is a separate code owner from this repository. [mcp-server/hatch_build.py](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/mcp-server/hatch_build.py); [mcp-server/package.json](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/mcp-server/package.json); [mcp-server/server.py](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/mcp-server/server.py)

## State, authorization, and process boundaries

OpenCode authorization is the explicit context.ask call in each handler; actual policy enforcement belongs to the host. URL protocols are checked but the implementation performs network requests and subprocess conversion with caller authority. The MCP route delegates its host-context behavior to the external shim; this repository does not implement an independent account/authentication store. [src/index.ts:websearchTool.execute and webfetch execute](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/src/index.ts); [mcp-server/server.py:_run_tool](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/mcp-server/server.py); [mcp-server/package.json](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/mcp-server/package.json)

The Wikipedia adapter computes a converter path under src/scripts/wikipedia_html_to_markdown.py, but that path is absent from the inspected tracked tree. The map records the invocation and runtime dependency without inventing an owned converter implementation. Domain temporary directories have cleanup blocks; returned large reports/PDFs and configured caches persist as artifacts. [src/index.ts:WIKIPEDIA_CONVERTER_SCRIPT](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/src/index.ts); [src/webfetch-handlers/domains/wikipedia.ts:convertWikipediaHtmlToMarkdown](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/src/webfetch-handlers/domains/wikipedia.ts); [src/index.ts:formatWebFetchOutput](https://github.com/dzackgarza/improved-webtools/blob/7d424949bfeb0d75cc67b662e98742df0dfcfa4c/src/index.ts)

## External dependencies

| Boundary | Responsibility outside the repository | Interface |
| --- | --- | --- |
| OpenCode host | Loads the plugin and supplies permission requests, cancellation, metadata and logging context. | Plugin API |
| Configured SearxNG instance | Executes search queries and returns JSON results, answers, suggestions and engine status. | HTTP GET /search JSON |
| Content and metadata services | Serves ordinary web/PDF URLs, arXiv API/assets, MediaWiki parse data, Arctic Shift post/comment trees, YouTube media and GitHub content. | HTTPS and tool-specific protocols |
| Local retrieval and conversion tools | curl, w3m, gh, tar, Pandoc, uvx/yt-dlp/Whisper and the referenced Wikipedia conversion script perform retrieval or document/media conversion with caller process authority. | Child process argv; some shell pipelines |
| Shared OpenCode-to-MCP shim | The pinned external @dzackgarza/opencode-plugin-mcp-shim supplies tool invocation context and loads the bundled plugin in Bun. | Bun process; JSON argv/stdout |

## Source coverage and exclusions

The inspected Git tree contains **108 tracked paths**. The CSV assigns **86 implementation, configuration, build, or test paths** to one primary model element each. Cross-cutting calls and shared state appear as relationships in the model. A primary owner is an indexing decision; it is not a claim that the file has only one responsibility. The census is a coverage check, not a claim that every source line was semantically read.

| Classification | Tracked paths |
| --- | ---: |
| build-and-test | 73 |
| documentation | 17 |
| excluded | 5 |
| implementation | 13 |

### Explicit exclusions

| Tracked path or prefix group | Count | Reason |
| --- | ---: | --- |
| `.specify/` | 15 | Planning, process and historical prose are not architecture evidence. |
| `AGENTS.md` | 1 | Repository prose, authored content, translation catalog, or asset; not executable architecture source |
| `CONTRIBUTING.md` | 1 | Repository prose, authored content, translation catalog, or asset; not executable architecture source |
| `LEDGER.md` | 1 | Planning, process and historical prose are not architecture evidence. |
| `PLAN.md` | 1 | Planning, process and historical prose are not architecture evidence. |
| `README.md` | 1 | Repository prose, authored content, translation catalog, or asset; not executable architecture source |
| `mcp-server/` | 1 | Repository prose, authored content, translation catalog, or asset; not executable architecture source |
| `src/` | 1 | Repository prose, authored content, translation catalog, or asset; not executable architecture source |

All tracked paths were classified before exclusions were counted. Generated source used by the implementation remains in the CSV with a generated role; authored corpora and generated data records are represented by their producer/consumer subsystem rather than expanded into diagram nodes.

## Regenerating the views

The canonical artifact is `docs/architecture/model.c4`. LikeC4 1.61.1 creates the checked-in Markdown/Mermaid and JSON exports. Run from the repository root with Node.js 22.23.3 or newer:

```sh
npx --yes likec4@1.61.1 validate --max-warnings 0 docs/architecture
npx --yes likec4@1.61.1 export markdown docs/architecture
npx --yes likec4@1.61.1 export json --pretty --skip-layout -o docs/architecture/model.json docs/architecture
```

When implementation changes, update semantic responsibilities, source links and relationship evidence first; then regenerate both native exports and the source ownership census.
