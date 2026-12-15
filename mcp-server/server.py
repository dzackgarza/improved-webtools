"""
FastMCP wrapper for improved-webtools webfetch and websearch.

This server imports the existing TypeScript plugin tools and exposes them
via the Model Context Protocol (MCP) without modifying any original code.

Usage:
    uv run fastmcp run server.py
"""

import json
import os
import subprocess
import sys
import urllib.request
from enum import Enum
from pathlib import Path
from typing import Annotated, Optional

from fastmcp import FastMCP, Context
from pydantic import Field

mcp = FastMCP(
    name="improved-webtools-mcp",
    instructions="Web search and fetch via SearxNG. Read URLs or search web with category filters.",
)

SERVER_DIR = Path(__file__).parent.resolve()
RUNTIME_DIR = SERVER_DIR / "_improved_webtools_runtime"
MCP_SHIM = RUNTIME_DIR / "run-tool.js"
PLUGIN_ENTRY = RUNTIME_DIR / "src" / "index.js"
PROJECT_ROOT = SERVER_DIR.parent


def _run_tool(tool_name: str, args: dict) -> str:
    """Execute a tool via bun run and return formatted output."""
    cmd = [
        "bun",
        "--no-deps",
        "run",
        str(MCP_SHIM),
        str(PLUGIN_ENTRY),
        tool_name,
        json.dumps(args),
    ]

    result = subprocess.run(
        cmd,
        cwd=str(PROJECT_ROOT) if (PROJECT_ROOT / "src/index.ts").is_file() else None,
        capture_output=True,
        text=True,
        timeout=30,
    )

    if result.returncode != 0:
        return f"Error executing {tool_name}: {result.stderr}"

    return result.stdout


class CacheRequest(Enum):
    """Decode the existing boolean wire field into named request variants."""

    REUSE = False
    REFRESH = True


@mcp.tool(
    annotations={
        "title": "Fetch Web Page",
        "readOnlyHint": True,
        "openWorldHint": True,
    }
)
async def webfetch(
    url: Annotated[str, Field(description="URL to fetch (http/https only)")],
    overwrite_cache: Annotated[
        CacheRequest, Field(description="Set to true to bypass cached results")
    ] = CacheRequest.REUSE,
    repair_metadata: Annotated[
        bool,
        Field(
            description="Repair arXiv library metadata only, preserving PDF/source artifacts"
        ),
    ] = False,
    ctx: Optional[Context] = None,
) -> str:
    """Use when you need to fetch a webpage URL as plain text. Handles GitHub, Reddit, YouTube, Wikipedia, and arXiv.

    Returns the complete page, never a truncated slice. A page over the inline limit is saved to a file
    and the response gives its path. Read what the task needs from that file, and state only what you read.
    """
    try:
        arguments: dict[str, object] = {"url": url}
        match overwrite_cache:
            case CacheRequest.REFRESH:
                arguments["overwrite_cache"] = True
            case CacheRequest.REUSE:
                pass
        if repair_metadata:
            arguments["repair_metadata"] = True
        return _run_tool("webfetch", arguments)
    except subprocess.TimeoutExpired:
        return f"Error: webfetch timeout (>30s) for URL: {url}"
    except Exception as e:
        return f"Error: {str(e)}"


@mcp.tool(
    annotations={
        "title": "Search Web",
        "readOnlyHint": True,
        "openWorldHint": True,
    }
)
async def websearch(
    query: Annotated[str, Field(description="Search query string")],
    category: Annotated[
        str,
        Field(description="Category: news, it, npm, pypi, gh, hf, science, arx, etc."),
    ] = "",
    num_results: Annotated[
        int, Field(description="Results per page (1-20)", ge=1, le=20)
    ] = 8,
    offset: Annotated[
        int, Field(description="Pagination offset (0-200)", ge=0, le=200)
    ] = 0,
    recency: Annotated[
        int, Field(description="Recency in days (1=day, 31=month, 365=year)")
    ] = 0,
    domains: Annotated[
        Optional[list[str]], Field(description="Specific domains to limit search to")
    ] = None,
    ctx: Optional[Context] = None,
) -> str:
    """Use when you need to search the web via SearxNG. Returns snippets with pagination support."""
    try:
        args: dict = {
            "query": query,
            "num_results": num_results,
            "offset": offset,
        }
        if category:
            args["category"] = category
        if recency:
            args["recency"] = recency
        if domains:
            args["domains"] = domains

        result = _run_tool("websearch", args)
        return result
    except subprocess.TimeoutExpired:
        return f"Error: websearch timeout (>30s) for query: {query}"
    except Exception as e:
        return f"Error: {str(e)}"


def main() -> None:
    url = os.environ.get("SEARXNG_INSTANCE_URL")
    if not url:
        print(
            "CRITICAL: SEARXNG_INSTANCE_URL is not set. MCP server cannot start.",
            file=sys.stderr,
        )
        sys.exit(1)

    try:
        with urllib.request.urlopen(url, timeout=5) as response:
            if response.getcode() >= 400:
                raise Exception(f"HTTP {response.getcode()}")
    except Exception as e:
        print(
            f"CRITICAL: SearxNG instance at {url} is unreachable: {e}",
            file=sys.stderr,
        )
        sys.exit(1)

    mcp.run()


if __name__ == "__main__":
    main()
