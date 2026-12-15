
# Improved Web Tools MCP Server

FastMCP wrapper providing `webfetch` and `websearch` capabilities.

## Installation

Install Python 3.11+, uv, Bun, curl and w3m. Set `SEARXNG_INSTANCE_URL` to a reachable SearxNG instance. The Python build bundles the repository’s TypeScript plugin and the shared MCP shim from their locked dependencies; no sibling checkout or manual npm installation is needed.

Set up the environment and install dependencies:

```bash
cd ./improved-webtools/mcp-server
uv sync --locked --dev
```

### Local Run

Execute the MCP server locally:

```bash
uv run improved-webtools-mcp
```

After editing the TypeScript plugin or shim dependency in a local checkout, rebuild the editable installation with `uv sync --locked --dev --reinstall-package improved-webtools-mcp`.

### Configuration

Add the server to your OpenCode configuration:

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

## MCP Tools

### `webfetch`

Fetches the text content of a URL.

- `url`: (string) The target URL.
- `overwrite_cache?`: (boolean, default false) Fetch and replace the stored response instead of reusing it.
- `repair_metadata?`: (boolean, default false) For arXiv library URLs only, repair repairable missing, malformed or schema-invalid metadata from Atom while preserving existing PDF/source/converted artifacts; full refresh remains `overwrite_cache: true`.

### `websearch`

Searches the web using specific query parameters.

- `query`: (string) Search terms.
- `category?`: (string) Narrow search to specific categories.
- `num_results?`: (number, 1–20, default 8) Number of results to return.
- `offset?`: (number, 0–200, default 0) Result pagination offset.
- `recency?`: (number, days) At most 1 selects the last day, at most 31 the last month, anything larger the last year; 0 or omitted applies no time filter.
- `domains?`: (string list) Restrict results to these domains.

The installed wheel contains Bun bundles of the TypeScript plugin and the pinned upstream `opencode-plugin-mcp-shim/run-tool.ts`. Both tools execute those assets from the installed package.

## Integration test

The cache contract regression builds the wheel directly and through the source distribution, runs its installed CLI via `uvx` from outside the checkout, and checks actual fetch content, cache behavior, and search results against a loopback HTTP server. Ensure Bun, curl and w3m are installed. Then run:

```bash
cd mcp-server
uv run --locked pytest -q -k cache_wire_contract
```

Relative `WEBFETCH_CACHE_DIR` paths resolve from the server launch directory for an installed wheel, or from the repository root for an editable checkout. The wheel contains only the two generated runtime bundles, never the webfetch cache.
