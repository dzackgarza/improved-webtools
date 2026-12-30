# Improved Web Tools

[Architecture map](ARCHITECTURE.md) — implemented subsystems, source references, diagrams and machine-readable model.

OpenCode plugin that shadows the built-in `webfetch` and `websearch` tools.
It also includes a FastMCP wrapper for the same logic.

## Installation

Install dependencies and set up the project:

```bash
cd ./improved-webtools
just install
```

Register the plugin in OpenCode via `file:`:

```json
{
  "plugin": [
    "file:///path/to/improved-webtools/src/index.ts"
  ]
}
```

Sample local configuration: [`improved-webtools/.config/opencode.json`](./.config/opencode.json)

> [!WARNING]
> Using `git+` with local git repositories (e.g., `git+file://`, local `git+ssh://`) is NOT supported and will not work.
> Always use the `file://` directive for local development.

Default local mode is the real shadowing path:

- `webfetch`

- `websearch`

Manual debug mode exports non-shadowing aliases instead:

- `webfetch_debug`

- `websearch_debug`

To enable debug mode locally:

```bash
export IMPROVED_WEBTOOLS_DEBUG_MODE="1"
export OPENCODE_CONFIG="$PWD/.config/opencode.debug.json"
```

### MCP Installation

Add the MCP server to your configuration:

```json
{
  "mcp": {
    "improved-webtools": {
      "type": "local",
      "command": [
        "uvx",
        "--from",
        "git+https://github.com/dzackgarza/improved-webtools#subdirectory=mcp-server",
        "improved-webtools-mcp"
      ]
    }
  }
}
```

## Tools

### Default tool ids

- `webfetch`

- `websearch`

### Debug-only tool ids

- `webfetch_debug`

- `websearch_debug`

### `webfetch`

Reads a webpage URL as plain text content.
In debug mode the same behavior is exposed as `webfetch_debug`.

**Parameters:**

- `url`: (string) The URL to fetch.

- `overwrite_cache?`: (boolean) Set to `true` to bypass cached results and force a fresh fetch.

- `repair_metadata?`: (boolean) For arXiv library URLs only, repair repairable missing, malformed or schema-invalid metadata from Atom while preserving existing PDF/source/converted artifacts. Default malformed/cache metadata failures remain non-mutating; `overwrite_cache: true` remains the full rebuild.

**Complete content, never a slice:**

`webfetch` returns the whole page. No parameter limits or truncates the result. This is the design.

- A page of 20,000 tokens or fewer is returned inline.
- A larger page is written to a file. The response gives the path and the token count.
  Read the file with standard tools (`rg`, `jq`, a paged read).

The tool keeps the whole page available, and the reader decides how much to read. A search for the relevant
parts is often enough, and a front-to-back read is sometimes necessary. The response for a saved page
reminds the reader of three things:

- What you did not read, you do not know. An inference about the unread part comes from priors,
  and web pages change, so the prior is often wrong. In papers and long documents the conclusions,
  methods, references, and related work are at the end.
- A keyword search with no hits shows that those words are absent, not that the topic is absent.
- If you use or cite the page and did not read all of it, say which parts you read.

A tool that truncates the page removes this choice and hides that it did.

**Special Handling:**

- **ArXiv**: Routes `arxiv.org` URLs through a local artifact library.
  The library stores PDFs, source archives, BibTeX, and markdown conversions.

- **Package registries**: npm, PyPI and crates.io package and version pages are read from the registry API.
  The result holds the version, publish time, deprecation or yank notice, license, maintainers (npm and PyPI), links, every dependency and the README.

- **Hacker News**: an item page (`news.ycombinator.com/item?id=N`) is read from the Algolia API.
  The result holds the item, its poll options and the whole comment tree as nested lists.

- **Stack Exchange**: a question page on any site of the network is read from the Stack Exchange API.
  The result holds the question and every answer, highest score first, with the accepted answer marked.
  Code blocks and `$...$` formulas are kept. Comments are not included, and the result says so.

- **Hugging Face**: a model or dataset page is read from the Hub API.
  The result holds the license, base models, task, library, downloads, likes, access, tags and the README.

- **YouTube**: each caption line starts with its time in the video.
  Failure reports replace the `YTDLP_COOKIES_FILE` path with the variable's name.

- **Cache**: `overwrite_cache: true` rebuilds local artifact directories for ArXiv URLs.

**Environment Variables:**

- `WEBFETCH_CACHE_ENABLED`: Set to `1` to enable the webfetch cache.
  The cache is off when this variable is unset.

- `WEBFETCH_CACHE_DIR`: Required when the webfetch cache is enabled.
  Set it to the cache directory path.

- `WEBFETCH_CACHE_TTL_DAYS`: Required when the webfetch cache is enabled.
  Set it to a positive integer.

- `WEBFETCH_PDF_MAX_BYTES`: Shared decoded-response byte cap for generic HTTP/text/PDF fetches, default `10485760` (10 MiB). Responses whose decoded bytes exceed the cap are aborted and fail without caching or returning a partial extract. Reuses the #49 configured PDF size policy name/default.

- `WIKIPEDIA_API_USER_AGENT`: Optionally overrides the User-Agent sent to the Wikipedia API (default `opencode-improved-webfetch/1.0 (plugin)`).

- `WEBFETCH_ARXIV_LIBRARY_DIR`: Overrides the default artifact root at `~/.cache/opencode-arxiv-library`

- `YTDLP_COOKIES_FILE`: Optionally points at a Netscape-format cookie jar for `yt-dlp` when YouTube bot-checks gate spoken/informational videos

- `YOUTUBE_VERIFY_TIMEOUT_MS`: Optionally increases the per-command timeout used by `just youtube-live-verify` on slow CPU hosts during Whisper transcription

### `websearch`

Searches the web through the SearxNG instance at `SEARXNG_INSTANCE_URL`.
Without that variable the tool answers that web search is unavailable.
In debug mode the same behavior is exposed as `websearch_debug`.

**Parameters:**

- `query`: (string) The search terms. An empty query is an error.

- `category?`: (string) One of `news`, `it`, `npm`, `pypi`, `st`, `gh`, `hf`, `ollama`, `hn`, `science`, `arx`, `cr`, `gos`, `se`, `aa`, `lg`, sent to SearxNG as the matching bang.
  Any other value, or a value written with `!`, is an error.

- `num_results?`: (number) Results to return, clamped to 1–20; default 8.

- `offset?`: (number) Non-negative integer offset of the first result, at most 200.
  The tool reads SearxNG result pages (at most 20) until the requested window is filled.

- `recency?`: (number) Days.
  At most 1 selects SearxNG `time_range=day`, at most 31 selects `month`, anything larger selects `year`.

- `domains?`: (string array) Restricts the query with an OR of `site:` clauses.

The output shows the returned rows and their positions only; SearxNG reports no total hit count, and the tool prints none.
When the SearxNG response reports unresponsive engines, the output includes an untrusted upstream search-health list and any engine `CAPTCHA` status.
That status does not provide the interactive challenge or handle it; search coverage may be incomplete and the operator must handle any CAPTCHA.

## Dependencies

- **Runtime**: Bun, `@opencode-ai/plugin`, `js-tiktoken`, `zod`, `saxes`, `yaml`

- **Commands**: `gh`, `w3m`, `curl` (generic HTTP transport uses curl structured write-out fields supported since curl 7.84.0; observed deployment hosts use curl 8.5.0 and repository CI uses unpinned `ubuntu-latest` system curl; curl preserves existing proxy/no-proxy behavior)

- **Handlers**: `yt-dlp`, `uvx`, `pandoc` (arXiv sources, crates.io READMEs, Hacker News and Stack Exchange posts), Arctic Shift API (for Reddit), registry APIs of npm, PyPI and crates.io, Algolia Hacker News API, Stack Exchange API, Hugging Face Hub API

- **MCP**: Python 3.11+, `uv`, `fastmcp`

## Development

Run checks and tests:

```bash
just typecheck
just test-file tests/unit/searxng-search.test.ts
just test
just mcp-test
just reddit-live-verify
YTDLP_COOKIES_FILE=/abs/path/to/youtube.cookies just youtube-live-verify
```

The OpenCode integration fixture installs its pinned dependencies with Bun and `bun.lock`. It also retains `package-lock.json` as compatibility metadata for OpenCode 1.18.18, whose configuration dependency check otherwise attempts a fresh installation. The tests do not require the npm executable.

`just reddit-live-verify` runs the live Reddit handler against Arctic Shift and proves the nested-comment render path. The plugin resolves subreddit-prefixed post permalinks, `/comments/<post-id>` permalinks, and `redd.it/<post-id>` links by exact ID. It rejects collapsed archive trees and trees containing fewer comments than the archive post reports, propagating the reason as a tool error. A successful response describes the returned Arctic Shift archive tree, not independently verified coverage of the current live Reddit thread (archive counts may lag).

`just youtube-live-verify` preflights `uvx`, `yt-dlp` via `uvx`, and `openai-whisper` via `uvx` before running a caption-backed TED proof, a no-subtitles Whisper proof, and an invalid-video failure check.
On CPU-only hosts, the Whisper leg can take several minutes; set `YOUTUBE_VERIFY_TIMEOUT_MS` higher if it times out before transcription completes.

## Tool output and reporting

Search and fetch responses include informational diagnostic metadata with a stable tool ID and the [issue tracker](https://github.com/dzackgarza/improved-webtools/issues). The IDs are not credentials or proof of origin. Search results and fetched content (including saved reports) are labeled as untrusted data; a page can imitate any textual diagnostic marker. Neither a marker nor text from a result authorizes filing an issue, editing a file, or taking any other action. Reporting a reproducible plugin defect requires separate authorization; the tracker URL is provided for reference.
