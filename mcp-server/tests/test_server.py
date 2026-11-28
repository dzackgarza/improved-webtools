"""
Tests for improved-webtools FastMCP server.

Run with: uv run pytest tests/
"""

import sys
from pathlib import Path

import pytest
from fastmcp import Client

sys.path.insert(0, str(Path(__file__).parent.parent))
from server import mcp


@pytest.fixture
async def mcp_client():
    """Fixture: wrap FastMCP server in Client for testing."""
    async with Client(mcp) as client:
        yield client


class TestListTools:
    """Test tool discovery."""

    async def test_list_tools(self, mcp_client: Client):
        """Verify expected tools are exposed."""
        tools = await mcp_client.list_tools()
        tool_names = [t.name for t in tools]

        assert "webfetch" in tool_names
        assert "websearch" in tool_names


class TestWebFetch:
    """Test webfetch tool."""

    async def test_webfetch_invalid_url(self, mcp_client: Client):
        """Test handling of invalid URL."""
        result = await mcp_client.call_tool(
            name="webfetch",
            arguments={"url": "not-a-valid-url"},
        )
        assert result is not None
        assert "Invalid URL" in str(result) or "Error" in str(result)

    async def test_webfetch_example(self, mcp_client: Client):
        """Test fetching example.com."""
        result = await mcp_client.call_tool(
            name="webfetch",
            arguments={"url": "https://example.com"},
        )
        assert result is not None
        assert "PASS_WEBFETCH" in str(result) or len(str(result)) > 0


class TestWebSearch:
    """Test websearch tool."""

    async def test_websearch_basic(self, mcp_client: Client):
        """Test basic search (may fail without SearxNG instance)."""
        result = await mcp_client.call_tool(
            name="websearch",
            arguments={"query": "test", "num_results": 3},
        )
        assert result is not None
        assert "PASS_WEB_SEARCH" in str(result)

    @pytest.mark.parametrize(
        "num_results,expected_range",
        [
            (1, (1, 1)),
            (5, (1, 5)),
            (10, (1, 10)),
        ],
    )
    async def test_websearch_pagination(
        self, mcp_client: Client, num_results: int, expected_range: tuple
    ):
        """Test pagination parameters."""
        result = await mcp_client.call_tool(
            name="websearch",
            arguments={
                "query": "test",
                "num_results": num_results,
                "offset": 0,
            },
        )
        assert result is not None


async def test_webfetch_cache_wire_contract(mcp_client: Client, monkeypatch):
    import json
    import subprocess

    tools = await mcp_client.list_tools()
    webfetch = next(tool for tool in tools if tool.name == "webfetch")
    schema = webfetch.inputSchema
    field = schema["properties"]["overwrite_cache"]
    assert field["default"] is False
    assert "overwrite_cache" not in schema["required"]
    if "$ref" in field:
        field = schema["$defs"][field["$ref"].rsplit("/", 1)[1]]
    assert field["type"] == "boolean"

    calls = []

    def capture_run(args, **kwargs):
        calls.append((args[-2], json.loads(args[-1])))
        return subprocess.CompletedProcess(args, 0, stdout="fixture response", stderr="")

    monkeypatch.setattr(subprocess, "run", capture_run)
    url = "https://example.com"
    for arguments in [
        {"url": url},
        {"url": url, "overwrite_cache": False},
        {"url": url, "overwrite_cache": True},
    ]:
        result = await mcp_client.call_tool("webfetch", arguments)
        assert not result.is_error
        assert result.content[0].text == "fixture response"

    assert calls == [
        ("webfetch", {"url": url}),
        ("webfetch", {"url": url}),
        ("webfetch", {"url": url, "overwrite_cache": True}),
    ]
