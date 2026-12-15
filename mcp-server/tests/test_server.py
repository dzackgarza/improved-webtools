"""
Tests for improved-webtools FastMCP server.

Run with: uv run pytest tests/
"""

import shutil
import subprocess
import sys
import zipfile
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
        webfetch = next(tool for tool in tools if tool.name == "webfetch")

        assert "webfetch" in tool_names
        assert "websearch" in tool_names
        assert "repair_metadata" in webfetch.inputSchema.get("properties", {})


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
        assert "[improved-webtools diagnostic] ID: improved-webtools/webfetch" in str(
            result
        )
        assert "https://github.com/dzackgarza/improved-webtools/issues" in str(result)


class TestWebSearch:
    """Test websearch tool."""

    async def test_websearch_basic(self, mcp_client: Client):
        """Test basic search (may fail without SearxNG instance)."""
        result = await mcp_client.call_tool(
            name="websearch",
            arguments={"query": "test", "num_results": 3},
        )
        assert result is not None
        assert "[improved-webtools diagnostic] ID: improved-webtools/websearch" in str(
            result
        )
        assert "https://github.com/dzackgarza/improved-webtools/issues" in str(result)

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


@pytest.fixture
def install_source(tmp_path, build_args):
    project = Path(__file__).resolve().parents[1]
    runtime = project / "_improved_webtools_runtime"
    if build_args is None:
        git = shutil.which("git")
        assert git is not None, (
            "Git is required for the Git-subdirectory installation test"
        )
        revision = subprocess.check_output(
            [git, "rev-parse", "HEAD"], cwd=project, text=True
        ).strip()
        return f"git+{project.parent.as_uri()}@{revision}#subdirectory=mcp-server"
    uv = shutil.which("uv")
    assert uv is not None, "uv is required to build the package under test"
    dist = tmp_path / "dist"
    runtime.mkdir(exist_ok=True)
    stale = runtime / "not-a-generated-bundle.test-cache"
    try:
        stale.write_text("cached content", encoding="utf-8")
        subprocess.run(
            [uv, "build", *build_args, "--out-dir", str(dist)], cwd=project, check=True
        )
    finally:
        stale.unlink()
    (wheel,) = dist.glob("*.whl")
    with zipfile.ZipFile(wheel) as archive:
        runtime_entries = {
            name for name in archive.namelist() if name.startswith(runtime.name + "/")
        }
    assert runtime_entries == {
        runtime.name + "/run-tool.js",
        runtime.name + "/src/index.js",
    }
    return str(wheel)


@pytest.mark.parametrize(
    "build_args",
    [["--wheel"], [], None],
    ids=["direct-wheel", "sdist-wheel", "git-subdirectory"],
)
async def test_webfetch_cache_wire_contract(tmp_path, build_args, install_source):
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    from threading import Thread
    from urllib.parse import urlsplit
    from fastmcp.client.transports import StdioTransport

    project = Path(__file__).resolve().parents[1]
    search_response = (
        project.parent / "tests/fixtures/real/searxng/openai-page1.json"
    ).read_bytes()

    class VersionedPage(BaseHTTPRequestHandler):
        document = b"<html><body>First revision</body></html>"
        reads = 0

        def do_HEAD(self):
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.send_header("Content-Length", str(len(self.document)))
            self.end_headers()

        def do_GET(self):
            if urlsplit(self.path).path == "/search":
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(search_response)
                return
            if self.path != "/":
                type(self).reads += 1
            self.do_HEAD()
            self.wfile.write(self.document)

    httpd = ThreadingHTTPServer(("127.0.0.1", 0), VersionedPage)
    thread = Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    url = f"http://127.0.0.1:{httpd.server_port}/"
    transport = StdioTransport(
        command="uvx",
        args=["--from", install_source, "improved-webtools-mcp"],
        cwd=str(tmp_path),
        env={
            **(
                {"UV_CACHE_DIR": str(tmp_path / "uv-cache")}
                if build_args is None
                else {}
            ),
            "SEARXNG_INSTANCE_URL": url,
            "WEBFETCH_CACHE_ENABLED": "1",
            "WEBFETCH_CACHE_DIR": str(tmp_path / "cache") if build_args else "cache",
            "WEBFETCH_CACHE_TTL_DAYS": "1",
            "IMPROVED_WEBTOOLS_DEBUG_MODE": "0",
        },
    )
    try:
        async with Client(transport) as mcp_client:
            tools = await mcp_client.list_tools()
            webfetch = next(tool for tool in tools if tool.name == "webfetch")
            schema = webfetch.inputSchema
            field = schema["properties"]["overwrite_cache"]
            assert field["default"] is False
            assert "overwrite_cache" not in schema["required"]
            if "$ref" in field:
                field = schema["$defs"][field["$ref"].rsplit("/", 1)[1]]
            assert field["type"] == "boolean"

            url += "document"
            initial = await mcp_client.call_tool("webfetch", {"url": url})
            assert not initial.is_error
            assert "First revision" in initial.content[0].text
            assert VersionedPage.reads == 1

            VersionedPage.document = b"<html><body>Second revision</body></html>"
            reused = await mcp_client.call_tool(
                "webfetch", {"url": url, "overwrite_cache": False}
            )
            assert not reused.is_error
            assert "First revision" in reused.content[0].text
            assert VersionedPage.reads == 1

            refreshed = await mcp_client.call_tool(
                "webfetch", {"url": url, "overwrite_cache": True}
            )
            assert not refreshed.is_error
            assert "Second revision" in refreshed.content[0].text
            assert VersionedPage.reads == 2

            latest = await mcp_client.call_tool("webfetch", {"url": url})
            assert not latest.is_error
            assert "Second revision" in latest.content[0].text
            assert VersionedPage.reads == 2

            search = await mcp_client.call_tool(
                "websearch", {"query": "openai", "num_results": 1}
            )
            assert not search.is_error
            assert "https://openai.com/" in search.content[0].text
            assert "Official site" in search.content[0].text
            assert (tmp_path / "cache").is_dir()
    finally:
        httpd.shutdown()
        thread.join()
        httpd.server_close()
