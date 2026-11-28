
# Improved Web Tools MCP Server

FastMCP wrapper providing `webfetch` and `websearch` capabilities.

## Installation

Set up the environment and install dependencies:

```bash
cd ./improved-webtools/mcp-server
uv sync --dev
```

### Local Run

Execute the MCP server locally:

```bash
uv run improved-webtools-mcp
```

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
        "git+https://github.com/dzack/opencode-plugins#subdirectory=improved-webtools/mcp-server",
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

### `websearch`

Searches the web using specific query parameters.

- `query`: (string) Search terms.
- `category?`: (string) Narrow search to specific categories.
- `num_results?`: (number) Number of results to return.
- `offset?`: (number) Result pagination offset.
- `recency?`: (number) Filter by recency.

The server delegates tool execution to the TypeScript plugin through `opencode-plugin-mcp-shim/run-tool.ts`.

## Integration test

The cache contract test runs the actual MCP server, sibling shim, and Bun plugin
against a versioned loopback HTTP server. Install the TypeScript dependencies
with `bun install --frozen-lockfile` in the project root, clone
[opencode-plugin-mcp-shim](https://github.com/dzackgarza/opencode-plugin-mcp-shim)
as a sibling checkout, and ensure `curl` and `w3m` are installed. Then run:

```bash
cd mcp-server
uv run --locked pytest -q -k cache_wire_contract
```
