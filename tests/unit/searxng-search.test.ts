import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { gzipSync } from "node:zlib";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import type { ToolContext } from "@opencode-ai/plugin";
import { createOpencodeClient } from "@opencode-ai/sdk";
import { z } from "zod";
import { ImprovedWebSearchPlugin } from "../../src/index";

type AskInput = Parameters<ToolContext["ask"]>[0];
type MetadataInput = Parameters<ToolContext["metadata"]>[0];

type MockContext = ToolContext & {
  asks: AskInput[];
  metadatas: MetadataInput[];
};

const searchPageSchema = z
  .object({
    results: z.array(
      z
        .object({
          url: z.string(),
        })
        .passthrough(),
    ),
  })
  .passthrough();

function inputUrl(input: string | Request | URL): string {
  if (typeof input === "string") {
    return input;
  }
  if (input instanceof URL) {
    return input.href;
  }
  return input.url;
}

function buildContext(): MockContext {
  const asks: AskInput[] = [];
  const metadatas: MetadataInput[] = [];
  return {
    sessionID: "ses_test",
    messageID: "msg_test",
    agent: "LocalMinimalShadow",
    directory: "/tmp",
    worktree: "/tmp",
    abort: new AbortController().signal,
    asks,
    metadatas,
    ask: async (input: AskInput) => {
      asks.push(input);
    },
    metadata: (input: MetadataInput) => {
      metadatas.push(input);
    },
  };
}

function streamFromText(text: string): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

function curlMetadata(
  statusCode: number,
  contentType: string,
  effectiveUrl: string,
  contentLength?: number,
): string {
  return [
    "",
    "__IMPROVED_WEBTOOLS_META__",
    String(statusCode),
    contentType,
    effectiveUrl,
    contentLength === undefined ? "" : String(contentLength),
    "__IMPROVED_WEBTOOLS_END__",
    "",
  ].join("\n");
}

async function startPartialServer(contentType: string, fullBody: Uint8Array): Promise<{
  url: string;
  close: () => Promise<void>;
}> {
  let connections = 0;
  const server = createServer((socket) => {
    let received = "";
    socket.on("data", (chunk) => {
      received += chunk.toString("utf8");
      if (!received.includes("\r\n\r\n")) {
        return;
      }
      connections += 1;
      const body =
        connections === 1
          ? fullBody.subarray(0, Math.min(8, fullBody.length))
          : fullBody;
      const headers = [
        "HTTP/1.1 200 OK",
        `Content-Type: ${contentType}`,
        `Content-Length: ${fullBody.byteLength}`,
        "Connection: close",
        "",
        "",
      ].join("\r\n");
      socket.end(Buffer.concat([Buffer.from(headers, "utf8"), Buffer.from(body)]));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    server.close();
    throw new Error("partial server did not expose a TCP port");
  }
  return {
    url: `http://127.0.0.1:${address.port}/`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

function fixtureText(relativePath: string): string {
  const path = new URL(`../fixtures/real/${relativePath}`, import.meta.url);
  return readFileSync(path, "utf8");
}

function fixtureJson(relativePath: string): z.infer<ReturnType<typeof z.json>> {
  return z.json().parse(JSON.parse(fixtureText(relativePath)));
}

async function loadPlugin(
  instanceUrl: string,
  options?: {
    webfetchCacheEnabled?: "0" | "1";
    webfetchCacheDir?: string;
    webfetchCacheTtlDays?: string;
  },
) {
  process.env.SEARXNG_INSTANCE_URL = instanceUrl;
  process.env.WEBFETCH_CACHE_ENABLED = options?.webfetchCacheEnabled ?? "1";
  process.env.WEBFETCH_CACHE_DIR =
    options?.webfetchCacheDir ??
    `/tmp/opencode-webfetch-test-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  if (options?.webfetchCacheTtlDays !== undefined) {
    process.env.WEBFETCH_CACHE_TTL_DAYS = options.webfetchCacheTtlDays;
  } else {
    delete process.env.WEBFETCH_CACHE_TTL_DAYS;
  }
  const client = createOpencodeClient({ baseUrl: "http://localhost" });
  Reflect.set(client.app, "log", async () => {});

  const plugin = await ImprovedWebSearchPlugin({
    client,
    project: {
      id: "test-project",
      worktree: "/tmp",
      time: { created: 0 },
    },
    directory: "/tmp",
    worktree: "/tmp",
    serverUrl: new URL("http://localhost"),
    $: Bun.$,
  });
  return {
    websearch: plugin.tool!.websearch,
    webfetch: plugin.tool!.webfetch,
  };
}

describe("searxng-search plugin", () => {
  const originalFetch = globalThis.fetch;
  const originalSpawn = Bun.spawn;
  const originalWrite = Bun.write;
  const originalSearxngUrl = process.env.SEARXNG_INSTANCE_URL;
  const originalCacheEnabled = process.env.WEBFETCH_CACHE_ENABLED;
  const originalCacheDir = process.env.WEBFETCH_CACHE_DIR;
  const originalCacheTtlDays = process.env.WEBFETCH_CACHE_TTL_DAYS;
  const originalArxivLibraryDir = process.env.WEBFETCH_ARXIV_LIBRARY_DIR;

  beforeEach(() => {
    globalThis.fetch = originalFetch;
    Reflect.set(Bun, "spawn", originalSpawn);
    Reflect.set(Bun, "write", originalWrite);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    Reflect.set(Bun, "spawn", originalSpawn);
    Reflect.set(Bun, "write", originalWrite);
    if (originalSearxngUrl === undefined) {
      delete process.env.SEARXNG_INSTANCE_URL;
    } else {
      process.env.SEARXNG_INSTANCE_URL = originalSearxngUrl;
    }
    if (originalCacheEnabled === undefined) {
      delete process.env.WEBFETCH_CACHE_ENABLED;
    } else {
      process.env.WEBFETCH_CACHE_ENABLED = originalCacheEnabled;
    }
    if (originalCacheDir === undefined) {
      delete process.env.WEBFETCH_CACHE_DIR;
    } else {
      process.env.WEBFETCH_CACHE_DIR = originalCacheDir;
    }
    if (originalCacheTtlDays === undefined) {
      delete process.env.WEBFETCH_CACHE_TTL_DAYS;
    } else {
      process.env.WEBFETCH_CACHE_TTL_DAYS = originalCacheTtlDays;
    }
    if (originalArxivLibraryDir === undefined) {
      delete process.env.WEBFETCH_ARXIV_LIBRARY_DIR;
    } else {
      process.env.WEBFETCH_ARXIV_LIBRARY_DIR = originalArxivLibraryDir;
    }
  });

  it("formats websearch results with pagination", async () => {
    const pageOpenAI1 = searchPageSchema.parse(fixtureJson("searxng/openai-page1.json"));
    const pageOpenAI2 = searchPageSchema.parse(fixtureJson("searxng/openai-page2.json"));
    const responses = new Map<string, z.infer<typeof searchPageSchema>>([
      ["openai|1", pageOpenAI1],
      ["openai|2", pageOpenAI2],
    ]);

    const openAiExpectedWindow = [...pageOpenAI1.results, ...pageOpenAI2.results].slice(1, 3);

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const url = new URL(request.url);
        const q = url.searchParams.get("q") ?? "";
        const page = Number(url.searchParams.get("pageno") ?? "1");
        const key = `${q}|${page}`;
        const body = responses.get(key);
        if (body === undefined) {
          return new Response(JSON.stringify({ error: `unexpected key ${key}` }), { status: 500 });
        }
        return new Response(JSON.stringify(body), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });

    try {
      const { websearch } = await loadPlugin(server.url.href);
      const context = buildContext();

      const output = await websearch.execute(
        {
          query: "openai",
          num_results: 2,
          offset: 1,
        },
        context,
      );

      expect(context.asks).toHaveLength(1);
      expect(context.asks[0]).toEqual({
        permission: "websearch",
        patterns: ["openai"],
        always: ["*"],
        metadata: {
          query: "openai",
        },
      });

      expect(context.metadatas).toHaveLength(1);
      expect(context.metadatas[0]).toEqual({
        title: "Web search: openai",
        metadata: {
          num_results: 2,
        },
      });

      expect(output).toContain("[improved-webtools diagnostic] ID: improved-webtools/websearch");
      expect(output).toContain("Showing results: 2-3\n");
      expect(output).toContain(openAiExpectedWindow[0]?.url ?? "");
      expect(output).toContain(openAiExpectedWindow[1]?.url ?? "");
    } finally {
      server.stop(true);
    }
  });

  it("returns results from a SearXNG response that has no number_of_results field", async () => {
    const page = z
      .object({
        results: z.array(z.object({ title: z.string(), url: z.string() }).passthrough()),
      })
      .passthrough()
      .parse(fixtureJson("searxng/searxng-page1.json"));
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        return new Response(JSON.stringify(page), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });

    try {
      const { websearch } = await loadPlugin(server.url.href);
      const output = await websearch.execute({ query: "searxng", num_results: 2 }, buildContext());

      expect(output).toContain("Returned results: 2");
      for (const [index, result] of page.results.slice(0, 2).entries()) {
        expect(output).toContain(`${index + 1}. ${result.title.trim()}\n   URL: ${result.url}`);
      }
    } finally {
      server.stop(true);
    }
  });

  it("surfaces CAPTCHA and unresponsive engine health in websearch output", async () => {
    const page = fixtureJson("searxng/openai-news-site-example-page1.json");
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        return new Response(JSON.stringify(page), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });
    try {
      const { websearch } = await loadPlugin(server.url.href);
      const output = await websearch.execute(
        { query: "openai (site:example.com)", num_results: 2 },
        buildContext(),
      );
      expect(output).toContain("Search health (untrusted upstream report):");
      expect(output).toContain("- startpage news: CAPTCHA");
      expect(output).toContain(
        "CAPTCHA reported by: startpage news. CAPTCHA handling requires operator action; search coverage may be incomplete.",
      );
    } finally {
      server.stop(true);
    }
  });

  it("rejects repair_metadata for non-arXiv URLs through the public tool", async () => {
    const { webfetch } = await loadPlugin("http://localhost/searxng");
    const output = await webfetch.execute(
      { url: "https://example.com/page", repair_metadata: true },
      buildContext(),
    );
    expect(output).toContain("repair_metadata is only supported for arXiv library URLs.");
  });

  it("returns validation errors for invalid category and offset", async () => {
    Reflect.set(
      globalThis,
      "fetch",
      async () =>
        new Response(
          JSON.stringify({
            query: "unused",
            results: [],
            answers: [],
            suggestions: [],
            unresponsive_engines: [],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );

    const { websearch } = await loadPlugin("http://localhost/searxng");
    const context = buildContext();

    const output = await websearch.execute(
      {
        query: "unused",
        category: "invalid_category",
      },
      context,
    );

    expect(output).toContain("[improved-webtools diagnostic] ID: improved-webtools/websearch");
    expect(output).toContain(`Invalid category: "invalid_category".`);
    expect(output).toContain(
      "Allowed categories: news, it, npm, pypi, st, gh, hf, ollama, hn, science, arx, cr, gos, se, aa, lg.",
    );
  });

  it("writes oversized webfetch content to /tmp and reports saved path", async () => {
    const largeText = fixtureText("wikipedia/fourier-transform.converted.md").repeat(2);
    const largePrefix = largeText.slice(0, 600).trim();
    const writes: Array<{ path: string; content: string }> = [];
    const tempRoot = await mkdtemp("/tmp/opencode-webfetch-oversized-test-");
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        return new Response(`<html><body><pre>${largeText}</pre></body></html>`, {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      },
    });

    try {
      Reflect.set(Bun, "write", async (path: string, content: string) => {
        writes.push({ path: String(path), content: String(content) });
      });
      const url = new URL("/big", server.url).toString();
      const { webfetch } = await loadPlugin(server.url.href, {
        webfetchCacheEnabled: "1",
        webfetchCacheDir: join(tempRoot, "cache"),
        webfetchCacheTtlDays: "90",
      });
      const context = buildContext();

      const output = await webfetch.execute({ url }, context);

      expect(context.asks).toHaveLength(1);
      expect(context.asks[0]).toEqual({
        permission: "webfetch",
        patterns: [url],
        always: ["*"],
        metadata: { url },
      });

      expect(context.metadatas).toHaveLength(1);
      expect(context.metadatas[0]?.title).toBe("Web fetch: 127.0.0.1/big");

      const oversizedWrite = writes.find((item) => item.path.startsWith("/tmp/webfetch-"));
      const cacheWrite = writes.find((item) => item.path.endsWith(".json"));
      expect(oversizedWrite).toBeDefined();
      expect(cacheWrite).toBeDefined();
      expect(oversizedWrite!.content).toContain(
        "[improved-webtools diagnostic] ID: improved-webtools/webfetch",
      );
      expect(oversizedWrite!.content).toContain("Route: default");
      expect(oversizedWrite!.content).toContain(`Source URL: ${url}`);
      expect(oversizedWrite!.content).toContain(largePrefix);

      expect(output).toContain("[improved-webtools diagnostic] ID: improved-webtools/webfetch");
      expect(output).toContain("Route: default");
      expect(output).toContain("Full report exceeds inline limit (20000 tokens).");
      expect(output).toContain(`Saved full content: ${oversizedWrite!.path}`);
      expect(output).toContain("Token count:");
    } finally {
      server.stop(true);
      await rm(tempRoot, { recursive: true, force: true });
      const saved = writes.find((item) => item.path.startsWith("/tmp/webfetch-"))?.path;
      if (saved !== undefined) {
        await rm(saved, { force: true });
      }
    }
  });

  it("downloads PDFs to a temp file and does not invoke w3m or cache binary output", async () => {
    const calls: string[][] = [];
    const requests: string[] = [];
    const tempRoot = await mkdtemp("/tmp/opencode-webfetch-pdf-cache-test-");
    const cacheDir = join(tempRoot, "cache");
    mkdirSync(cacheDir, { recursive: true });
    const pdfBytes = new Uint8Array(13264);
    pdfBytes.set(new TextEncoder().encode("%PDF-1.4\nfixture\n"), 0);
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        requests.push(`${request.method} ${new URL(request.url).pathname}`);
        if (request.method === "HEAD") {
          return new Response("", { headers: { "content-type": "text/html" } });
        }
        return new Response(pdfBytes, {
          status: 200,
          headers: { "content-type": "application/pdf" },
        });
      },
    });
    const originalSpawn = Bun.spawn;
    Reflect.set(Bun, "spawn", (args: string[], options?: Parameters<typeof Bun.spawn>[1]) => {
      calls.push(args);
      return originalSpawn(args, options);
    });

    try {
      const pdfUrl = new URL("/dummy.pdf", server.url).toString();
      const { webfetch } = await loadPlugin(server.url.href, {
        webfetchCacheEnabled: "1",
        webfetchCacheDir: cacheDir,
        webfetchCacheTtlDays: "90",
      });
      const context = buildContext();

      const output = await webfetch.execute({ url: pdfUrl }, context);

      expect(calls.some((args) => args[0] === "w3m")).toBe(false);
      expect(requests).toEqual(["GET /dummy.pdf"]);
      expect(readdirSync(cacheDir)).toEqual([]);
      expect(output).toContain("[improved-webtools diagnostic] ID: improved-webtools/webfetch");
      expect(output).toContain("Route: default/binary-pdf");
      expect(output).toContain("Binary content detected: application/pdf.");
      expect(output).toContain("Content-Length: 13264 bytes");
      const savedPath = output.match(/Saved PDF: (.+)/)?.[1]?.trim();
      expect(savedPath).toBeDefined();
      expect(savedPath!.endsWith("/document.pdf")).toBe(true);
      expect(readFileSync(savedPath!)).toEqual(Buffer.from(pdfBytes));
      await rm(dirname(savedPath!), { recursive: true, force: true });
    } finally {
      Reflect.set(Bun, "spawn", originalSpawn);
      server.stop(true);
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("reports PDF Content-Length only when the actual response header is present", async () => {
    const pdfBody = new Uint8Array(1024);
    pdfBody.set(new TextEncoder().encode("%PDF-1.4\nchunked pdf fixture\n"), 0);
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(pdfBody);
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "application/pdf" },
        });
      },
    });
    try {
      const url = server.url.href;
      const { webfetch } = await loadPlugin(url, { webfetchCacheEnabled: "0" });
      const output = await webfetch.execute({ url }, buildContext());
      expect(output).toContain("Route: default/binary-pdf");
      expect(output).not.toContain("Content-Length:");
      const savedPath = output.match(/Saved PDF: (.+)/)?.[1]?.trim();
      expect(savedPath).toBeDefined();
      expect(readFileSync(savedPath!)).toEqual(Buffer.from(pdfBody));
      await rm(dirname(savedPath!), { recursive: true, force: true });
    } finally {
      server.stop(true);
    }
  });

  it("treats complete HTTP 404/500 error response bodies as distinct from transport failure", async () => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === "/500") {
          return new Response("<html><body><pre>500 error body</pre></body></html>", {
            status: 500,
            headers: { "content-type": "text/html; charset=utf-8" },
          });
        }
        return new Response("<html><body><pre>404 missing page body</pre></body></html>", {
          status: 404,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      },
    });
    try {
      const { webfetch } = await loadPlugin(server.url.href, { webfetchCacheEnabled: "0" });
      const context = buildContext();
      for (const [path, body] of [
        ["/missing", "404 missing page body"],
        ["/500", "500 error body"],
      ] as const) {
        const url = new URL(path, server.url).toString();
        const output = await webfetch.execute({ url }, context);
        expect(output).toContain("Route: default");
        expect(output).toContain(`Source URL: ${url}`);
        expect(output).toContain(body);
        expect(output).not.toContain("Failed to fetch URL.");
      }
    } finally {
      server.stop(true);
    }
  });

  it("expires stale webfetch cache entries by TTL using the URL hash key", async () => {
    const tempRoot = await mkdtemp("/tmp/opencode-webfetch-cache-ttl-test-");
    const cacheDir = join(tempRoot, "cache");
    mkdirSync(cacheDir, { recursive: true });
    let curlCalls = 0;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        return new Response("<html><body><pre>fresh after ttl</pre></body></html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      },
    });
    const originalSpawn = Bun.spawn;
    Reflect.set(Bun, "spawn", (args: string[], options?: Parameters<typeof Bun.spawn>[1]) => {
      if (args[0] === "curl") {
        curlCalls += 1;
      }
      return originalSpawn(args, options);
    });
    try {
      const url = server.url.href;
      const cachePath = join(cacheDir, `${createHash("sha256").update(url).digest("hex")}.json`);
      writeFileSync(
        cachePath,
        JSON.stringify({
          url,
          routeName: "default",
          sourceUrl: url,
          content: "stale cached content",
          cachedAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString(),
        }),
      );
      const { webfetch } = await loadPlugin(url, {
        webfetchCacheEnabled: "1",
        webfetchCacheDir: cacheDir,
        webfetchCacheTtlDays: "1",
      });
      const output = await webfetch.execute({ url }, buildContext());
      expect(curlCalls).toBe(1);
      expect(output).toContain("fresh after ttl");
      expect(output).not.toContain("stale cached content");
      expect(JSON.parse(readFileSync(cachePath, "utf8")).content).toContain("fresh after ttl");
    } finally {
      Reflect.set(Bun, "spawn", originalSpawn);
      server.stop(true);
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("uses one GET for HEAD/GET disagreement and renders compressed redirect HTML", async () => {
    const requests: string[] = [];
    const compressed = gzipSync(
      Buffer.from(
        '<html><body><a href="dir/page.html">relative link</a> α</body></html>',
        "utf8",
      ),
    );
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const path = new URL(request.url).pathname;
        requests.push(`${request.method} ${path}`);
        if (request.method === "HEAD") {
          return new Response("HEAD SHOULD NOT BE USED", {
            status: 500,
            headers: { "content-type": "text/plain" },
          });
        }
        if (path === "/redirect") {
          return new Response(null, { status: 302, headers: { location: "/final" } });
        }
        if (path === "/final") {
          return new Response(compressed, {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8", "content-encoding": "gzip" },
          });
        }
        return new Response("unexpected", { status: 404 });
      },
    });
    try {
      const redirectUrl = new URL("/redirect", server.url).toString();
      const { webfetch } = await loadPlugin(server.url.href, { webfetchCacheEnabled: "0" });
      const output = await webfetch.execute({ url: redirectUrl }, buildContext());

      expect(requests).toEqual(["GET /redirect", "GET /final"]);
      expect(output).toContain("Route: default");
      expect(output).toContain(`Source URL: ${redirectUrl}`);
      expect(output).toContain("relative link");
      expect(output).toContain("α");
      expect(output).not.toContain("Saved full content:");
    } finally {
      server.stop(true);
    }
  });

  it("preserves curl proxy/no-proxy environment behavior and deadline args", async () => {
    const originalHttpProxy = process.env.http_proxy;
    const originalNoProxy = process.env.no_proxy;
    const calls: string[][] = [];
    let proxyHits = 0;
    const proxyServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        proxyHits += 1;
        return new Response("<html><body><pre>through proxy env</pre></body></html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      },
    });
    const directServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        return new Response("<html><body><pre>direct via no_proxy</pre></body></html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      },
    });
    const originalSpawn = Bun.spawn;
    Reflect.set(Bun, "spawn", (args: string[], options?: Parameters<typeof Bun.spawn>[1]) => {
      calls.push(args);
      return originalSpawn(args, options);
    });
    try {
      process.env.http_proxy = proxyServer.url.href;
      delete process.env.no_proxy;
      const { webfetch } = await loadPlugin("http://localhost/searxng", {
        webfetchCacheEnabled: "0",
      });
      const context = buildContext();
      const proxied = await webfetch.execute(
        { url: "http://example.invalid/proxied" },
        context,
      );
      expect(proxied).toContain("through proxy env");
      expect(proxyHits).toBeGreaterThan(0);

      process.env.no_proxy = "127.0.0.1";
      const hitsBeforeDirect = proxyHits;
      const directUrl = new URL("/direct", directServer.url).toString();
      const direct = await webfetch.execute({ url: directUrl }, context);
      expect(direct).toContain("direct via no_proxy");
      expect(proxyHits).toBe(hitsBeforeDirect);

      const curlCalls = calls.filter((args) => args[0] === "curl");
      expect(curlCalls.length).toBeGreaterThanOrEqual(2);
      for (const args of curlCalls) {
        const maxTimeIndex = args.indexOf("--max-time");
        expect(maxTimeIndex).toBeGreaterThanOrEqual(0);
        expect(args[maxTimeIndex + 1]).toBe("30");
      }
    } finally {
      Reflect.set(Bun, "spawn", originalSpawn);
      proxyServer.stop(true);
      directServer.stop(true);
      if (originalHttpProxy === undefined) {
        delete process.env.http_proxy;
      } else {
        process.env.http_proxy = originalHttpProxy;
      }
      if (originalNoProxy === undefined) {
        delete process.env.no_proxy;
      } else {
        process.env.no_proxy = originalNoProxy;
      }
    }
  });

  it("enforces WEBFETCH_PDF_MAX_BYTES on decoded gzip and unknown-length streams", async () => {
    const originalMax = process.env.WEBFETCH_PDF_MAX_BYTES;
    process.env.WEBFETCH_PDF_MAX_BYTES = "2048";
    const tempRoot = await mkdtemp("/tmp/opencode-webfetch-limit-test-");
    const cacheDir = join(tempRoot, "cache");
    mkdirSync(cacheDir, { recursive: true });
    const encoded = gzipSync(Buffer.from("A".repeat(100_000), "utf8"));
    let sent = 0;
    let streamCancelled = false;
    const totalStreamBytes = 200 * 512;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === "/gzip") {
          return new Response(encoded, {
            status: 200,
            headers: { "content-type": "text/html", "content-encoding": "gzip" },
          });
        }
        if (path === "/stream") {
          const stream = new ReadableStream<Uint8Array>({
            async pull(controller) {
              if (streamCancelled || sent >= totalStreamBytes) {
                controller.close();
                return;
              }
              await Bun.sleep(5);
              if (streamCancelled) {
                controller.close();
                return;
              }
              controller.enqueue(new TextEncoder().encode("B".repeat(512)));
              sent += 512;
            },
            cancel() {
              streamCancelled = true;
            },
          });
          return new Response(stream, {
            status: 200,
            headers: { "content-type": "text/html" },
          });
        }
        return new Response("unexpected", { status: 404 });
      },
    });
    try {
      const beforeDirs = new Set(
        readdirSync(tmpdir()).filter((name) => name.startsWith("webfetch-http-")),
      );
      const { webfetch } = await loadPlugin(server.url.href, {
        webfetchCacheEnabled: "1",
        webfetchCacheDir: cacheDir,
        webfetchCacheTtlDays: "90",
      });
      const context = buildContext();

      const gzipOutput = await webfetch.execute(
        { url: new URL("/gzip", server.url).toString() },
        context,
      );
      expect(gzipOutput).toContain("Failed to fetch URL.");
      expect(gzipOutput).toContain("WEBFETCH_PDF_MAX_BYTES (2048 bytes)");
      expect(readdirSync(cacheDir)).toEqual([]);

      const streamOutput = await webfetch.execute(
        { url: new URL("/stream", server.url).toString() },
        context,
      );
      expect(streamOutput).toContain("Failed to fetch URL.");
      expect(streamOutput).toContain("WEBFETCH_PDF_MAX_BYTES (2048 bytes)");
      expect(streamCancelled || sent < totalStreamBytes).toBe(true);
      expect(sent).toBeLessThan(totalStreamBytes);
      expect(readdirSync(cacheDir)).toEqual([]);

      const afterDirs = readdirSync(tmpdir()).filter(
        (name) => name.startsWith("webfetch-http-") && !beforeDirs.has(name),
      );
      expect(afterDirs).toEqual([]);
    } finally {
      server.stop(true);
      await rm(tempRoot, { recursive: true, force: true });
      if (originalMax === undefined) {
        delete process.env.WEBFETCH_PDF_MAX_BYTES;
      } else {
        process.env.WEBFETCH_PDF_MAX_BYTES = originalMax;
      }
    }
  });

  it("fails with cleanup and no cache when the extractor exits nonzero", async () => {
    const tempRoot = await mkdtemp("/tmp/opencode-webfetch-extractor-fail-test-");
    const cacheDir = join(tempRoot, "cache");
    mkdirSync(cacheDir, { recursive: true });
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        return new Response("<html><body><pre>extractor failure fixture</pre></body></html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      },
    });
    const originalSpawn = Bun.spawn;
    Reflect.set(Bun, "spawn", (args: string[], options?: Parameters<typeof Bun.spawn>[1]) => {
      if (args[0] === "w3m") {
        return {
          stdin: undefined,
          stdout: streamFromText(""),
          stderr: streamFromText("simulated w3m failure"),
          exited: Promise.resolve(2),
          kill: () => {},
        };
      }
      return originalSpawn(args, options);
    });
    try {
      const beforeDirs = new Set(
        readdirSync(tmpdir()).filter((name) => name.startsWith("webfetch-http-")),
      );
      const { webfetch } = await loadPlugin(server.url.href, {
        webfetchCacheEnabled: "1",
        webfetchCacheDir: cacheDir,
        webfetchCacheTtlDays: "90",
      });
      const output = await webfetch.execute({ url: server.url.href }, buildContext());
      expect(output).toContain("Failed to fetch URL.");
      expect(output).toContain("default webfetch failed (exit 2)");
      expect(readdirSync(cacheDir)).toEqual([]);
      const afterDirs = readdirSync(tmpdir()).filter(
        (name) => name.startsWith("webfetch-http-") && !beforeDirs.has(name),
      );
      expect(afterDirs).toEqual([]);
    } finally {
      Reflect.set(Bun, "spawn", originalSpawn);
      server.stop(true);
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("applies WEBFETCH_PDF_MAX_BYTES to PDF over-cap and rejects invalid env values", async () => {
    const originalMax = process.env.WEBFETCH_PDF_MAX_BYTES;
    process.env.WEBFETCH_PDF_MAX_BYTES = "2048";
    const tempRoot = await mkdtemp("/tmp/opencode-webfetch-pdf-limit-test-");
    const cacheDir = join(tempRoot, "cache");
    mkdirSync(cacheDir, { recursive: true });
    const pdfBody = new Uint8Array(4096);
    pdfBody.set(new TextEncoder().encode("%PDF-1.4\noversize pdf fixture\n"), 0);
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        return new Response(pdfBody, {
          status: 200,
          headers: { "content-type": "application/pdf" },
        });
      },
    });
    try {
      const beforePdfDirs = new Set(
        readdirSync(tmpdir()).filter((name) => name.startsWith("webfetch-pdf-")),
      );
      const beforeHttpDirs = new Set(
        readdirSync(tmpdir()).filter((name) => name.startsWith("webfetch-http-")),
      );
      const { webfetch } = await loadPlugin(server.url.href, {
        webfetchCacheEnabled: "1",
        webfetchCacheDir: cacheDir,
        webfetchCacheTtlDays: "90",
      });
      const context = buildContext();
      const oversized = await webfetch.execute({ url: server.url.href }, context);
      expect(oversized).toContain("Failed to fetch URL.");
      expect(oversized).toContain("WEBFETCH_PDF_MAX_BYTES (2048 bytes)");
      expect(readdirSync(cacheDir)).toEqual([]);
      expect(
        readdirSync(tmpdir()).filter(
          (name) => name.startsWith("webfetch-pdf-") && !beforePdfDirs.has(name),
        ),
      ).toEqual([]);
      expect(
        readdirSync(tmpdir()).filter(
          (name) => name.startsWith("webfetch-http-") && !beforeHttpDirs.has(name),
        ),
      ).toEqual([]);

      process.env.WEBFETCH_PDF_MAX_BYTES = "not-a-number";
      const invalid = await webfetch.execute({ url: server.url.href }, context);
      expect(invalid).toContain("Failed to fetch URL.");
      expect(invalid).toContain("WEBFETCH_PDF_MAX_BYTES must be a positive integer.");
      expect(readdirSync(cacheDir)).toEqual([]);
    } finally {
      server.stop(true);
      await rm(tempRoot, { recursive: true, force: true });
      if (originalMax === undefined) {
        delete process.env.WEBFETCH_PDF_MAX_BYTES;
      } else {
        process.env.WEBFETCH_PDF_MAX_BYTES = originalMax;
      }
    }
  });

  it("rejects partial transfers without publishing or caching, then fetches complete body", async () => {
    const tempRoot = await mkdtemp("/tmp/opencode-webfetch-partial-test-");
    const cacheDir = join(tempRoot, "cache");
    mkdirSync(cacheDir, { recursive: true });
    const fullBody = Buffer.from(
      "<html><body><pre>COMPLETE BODY CONTENT</pre></body></html>",
      "utf8",
    );
    const partial = await startPartialServer("text/html", fullBody);
    try {
      const beforeHttpDirs = new Set(
        readdirSync(tmpdir()).filter((name) => name.startsWith("webfetch-http-")),
      );
      const { webfetch } = await loadPlugin(partial.url, {
        webfetchCacheEnabled: "1",
        webfetchCacheDir: cacheDir,
        webfetchCacheTtlDays: "90",
      });
      const context = buildContext();

      const failed = await webfetch.execute({ url: partial.url }, context);
      expect(failed).toContain("Failed to fetch URL.");
      expect(failed).toContain("Reason: curl transport failed");
      expect(readdirSync(cacheDir)).toEqual([]);
      expect(
        readdirSync(tmpdir()).filter(
          (name) => name.startsWith("webfetch-http-") && !beforeHttpDirs.has(name),
        ),
      ).toEqual([]);

      const complete = await webfetch.execute({ url: partial.url }, context);
      expect(complete).toContain("Route: default");
      expect(complete).toContain("COMPLETE BODY CONTENT");
    } finally {
      await partial.close();
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("rejects partial PDF transfers without leaving a complete PDF artifact or cache entry", async () => {
    const tempRoot = await mkdtemp("/tmp/opencode-webfetch-partial-pdf-test-");
    const cacheDir = join(tempRoot, "cache");
    mkdirSync(cacheDir, { recursive: true });
    const pdfBody = new Uint8Array(2048);
    pdfBody.set(new TextEncoder().encode("%PDF-1.4\npartial pdf fixture\n"), 0);
    const partial = await startPartialServer("application/pdf", pdfBody);
    try {
      const beforePdfDirs = new Set(
        readdirSync(tmpdir()).filter((name) => name.startsWith("webfetch-pdf-")),
      );
      const beforeHttpDirs = new Set(
        readdirSync(tmpdir()).filter((name) => name.startsWith("webfetch-http-")),
      );
      const { webfetch } = await loadPlugin(partial.url, {
        webfetchCacheEnabled: "1",
        webfetchCacheDir: cacheDir,
        webfetchCacheTtlDays: "90",
      });
      const failed = await webfetch.execute({ url: partial.url }, buildContext());
      expect(failed).toContain("Failed to fetch URL.");
      expect(failed).toContain("Reason: curl transport failed");
      expect(readdirSync(cacheDir)).toEqual([]);
      const afterPdfDirs = readdirSync(tmpdir()).filter(
        (name) => name.startsWith("webfetch-pdf-") && !beforePdfDirs.has(name),
      );
      expect(afterPdfDirs).toEqual([]);
      expect(
        readdirSync(tmpdir()).filter(
          (name) => name.startsWith("webfetch-http-") && !beforeHttpDirs.has(name),
        ),
      ).toEqual([]);

      const complete = await webfetch.execute({ url: partial.url }, buildContext());
      expect(complete).toContain("Route: default/binary-pdf");
      const savedPath = complete.match(/Saved PDF: (.+)/)?.[1]?.trim();
      expect(savedPath).toBeDefined();
      expect(readFileSync(savedPath!)).toEqual(Buffer.from(pdfBody));
      expect(readdirSync(cacheDir)).toEqual([]);
      await rm(dirname(savedPath!), { recursive: true, force: true });
    } finally {
      await partial.close();
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("cancels after headers without publishing or caching a partial response", async () => {
    const tempRoot = await mkdtemp("/tmp/opencode-webfetch-cancel-test-");
    const cacheDir = join(tempRoot, "cache");
    mkdirSync(cacheDir, { recursive: true });
    let notifyStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      notifyStarted = resolve;
    });
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("<html><body><pre>prefix"));
            notifyStarted?.();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      },
    });
    try {
      const beforeHttpDirs = new Set(
        readdirSync(tmpdir()).filter((name) => name.startsWith("webfetch-http-")),
      );
      const url = server.url.href;
      const { webfetch } = await loadPlugin(url, {
        webfetchCacheEnabled: "1",
        webfetchCacheDir: cacheDir,
        webfetchCacheTtlDays: "90",
      });
      const controller = new AbortController();
      const context = { ...buildContext(), abort: controller.signal };
      const pending = webfetch.execute({ url }, context);
      await started;
      await Bun.sleep(100);
      controller.abort();
      const output = await pending;
      expect(output).toContain("Failed to fetch URL.");
      expect(output).toContain("cancelled");
      expect(readdirSync(cacheDir)).toEqual([]);
      const afterHttpDirs = readdirSync(tmpdir()).filter(
        (name) => name.startsWith("webfetch-http-") && !beforeHttpDirs.has(name),
      );
      expect(afterHttpDirs).toEqual([]);
    } finally {
      server.stop(true);
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("cancels PDF transfer after headers without complete PDF artifact or cache entry", async () => {
    const tempRoot = await mkdtemp("/tmp/opencode-webfetch-cancel-pdf-test-");
    const cacheDir = join(tempRoot, "cache");
    mkdirSync(cacheDir, { recursive: true });
    let notifyStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      notifyStarted = resolve;
    });
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("%PDF-1.4\nprefix"));
            notifyStarted?.();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "application/pdf" },
        });
      },
    });
    try {
      const beforePdfDirs = new Set(
        readdirSync(tmpdir()).filter((name) => name.startsWith("webfetch-pdf-")),
      );
      const beforeHttpDirs = new Set(
        readdirSync(tmpdir()).filter((name) => name.startsWith("webfetch-http-")),
      );
      const url = server.url.href;
      const { webfetch } = await loadPlugin(url, {
        webfetchCacheEnabled: "1",
        webfetchCacheDir: cacheDir,
        webfetchCacheTtlDays: "90",
      });
      const controller = new AbortController();
      const context = { ...buildContext(), abort: controller.signal };
      const pending = webfetch.execute({ url }, context);
      await started;
      await Bun.sleep(100);
      controller.abort();
      const output = await pending;
      expect(output).toContain("Failed to fetch URL.");
      expect(output).toContain("cancelled");
      expect(readdirSync(cacheDir)).toEqual([]);
      expect(
        readdirSync(tmpdir()).filter(
          (name) => name.startsWith("webfetch-pdf-") && !beforePdfDirs.has(name),
        ),
      ).toEqual([]);
      expect(
        readdirSync(tmpdir()).filter(
          (name) => name.startsWith("webfetch-http-") && !beforeHttpDirs.has(name),
        ),
      ).toEqual([]);
    } finally {
      server.stop(true);
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("routes youtube URLs through transcript extraction pipeline", async () => {
    const listSubs = fixtureText("youtube/dQw4w9WgXcQ.list-subs.txt");
    const vtt = fixtureText("youtube/dQw4w9WgXcQ.en.vtt");

    Reflect.set(Bun, "spawn", (args: string[]) => {
      if (args[0] === "uvx" && args.includes("yt-dlp") && args.includes("--list-subs")) {
        return {
          stdout: streamFromText(listSubs),
          stderr: streamFromText(""),
          exited: Promise.resolve(0),
        };
      }

      if (args[0] === "uvx" && args.includes("yt-dlp") && args.includes("--write-subs")) {
        const outputIndex = args.indexOf("-o");
        const template = outputIndex >= 0 ? args[outputIndex + 1] : undefined;
        if (template !== undefined) {
          const dir = dirname(template);
          mkdirSync(dir, { recursive: true });
          writeFileSync(join(dir, "dQw4w9WgXcQ.en.vtt"), vtt);
        }
        return {
          stdout: streamFromText(fixtureText("youtube/dQw4w9WgXcQ.write-subs.out")),
          stderr: streamFromText(fixtureText("youtube/dQw4w9WgXcQ.write-subs.err")),
          exited: Promise.resolve(0),
        };
      }

      return { exited: Promise.resolve(1) };
    });

    const { webfetch } = await loadPlugin("http://localhost/searxng");
    const context = buildContext();

    const output = await webfetch.execute(
      {
        url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      },
      context,
    );

    expect(output).toContain("[improved-webtools diagnostic] ID: improved-webtools/webfetch");
    expect(output).toContain("Route: youtube");
    expect(output).toContain("# YouTube Transcript");
    expect(output).toContain("We're no strangers to");
  });

  it("routes wikipedia URLs through parse API and markdown conversion", async () => {
    const parseFixture = fixtureJson("wikipedia/parse-fourier-transform.json");
    const converted = fixtureText("wikipedia/fourier-transform.converted.md");
    const convertedShort = converted.split("\n").slice(0, 120).join("\n");

    Reflect.set(globalThis, "fetch", async () => {
      return new Response(JSON.stringify(parseFixture), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    Reflect.set(Bun, "spawn", () => ({
      stdout: streamFromText(convertedShort),
      stderr: streamFromText(""),
      exited: Promise.resolve(0),
    }));

    const { webfetch } = await loadPlugin("http://localhost/searxng");
    const context = buildContext();

    const output = await webfetch.execute(
      {
        url: "https://en.wikipedia.org/wiki/Fourier_transform",
      },
      context,
    );

    expect(output).toContain("[improved-webtools diagnostic] ID: improved-webtools/webfetch");
    expect(output).toContain("Route: wikipedia");
    expect(output).toContain("# Fourier transform");
  });

  it("uses webfetch cache on repeated URL requests with cache enabled", async () => {
    const tempRoot = await mkdtemp("/tmp/opencode-webfetch-cache-test-");
    const cacheDir = join(tempRoot, "cache");
    const calls: string[][] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        return new Response("<html><body><pre>cached page content</pre></body></html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      },
    });
    const originalSpawn = Bun.spawn;
    Reflect.set(Bun, "spawn", (args: string[], options?: Parameters<typeof Bun.spawn>[1]) => {
      calls.push(args);
      return originalSpawn(args, options);
    });

    try {
      const url = server.url.href;
      const { webfetch } = await loadPlugin(server.url.href, {
        webfetchCacheEnabled: "1",
        webfetchCacheDir: cacheDir,
        webfetchCacheTtlDays: "90",
      });
      const context = buildContext();

      const first = await webfetch.execute({ url }, context);
      const second = await webfetch.execute({ url }, context);

      expect(calls.filter((args) => args[0] === "curl")).toHaveLength(1);
      expect(first).toContain("Route: default");
      expect(second).toContain("Route: default/cache");
    } finally {
      Reflect.set(Bun, "spawn", originalSpawn);
      server.stop(true);
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("refreshes plugin-wide webfetch cache entries when overwrite_cache is true", async () => {
    const tempRoot = await mkdtemp("/tmp/opencode-webfetch-cache-refresh-test-");
    const cacheDir = join(tempRoot, "cache");
    const pages = ["first page content", "refreshed page content"];
    let pageIndex = 0;
    const calls: string[][] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        const page = pages[Math.min(pageIndex, pages.length - 1)]!;
        pageIndex += 1;
        return new Response(`<html><body><pre>${page}</pre></body></html>`, {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      },
    });
    const originalSpawn = Bun.spawn;
    Reflect.set(Bun, "spawn", (args: string[], options?: Parameters<typeof Bun.spawn>[1]) => {
      calls.push(args);
      return originalSpawn(args, options);
    });

    try {
      const url = server.url.href;
      const { webfetch } = await loadPlugin(server.url.href, {
        webfetchCacheEnabled: "1",
        webfetchCacheDir: cacheDir,
        webfetchCacheTtlDays: "90",
      });
      const context = buildContext();

      const first = await webfetch.execute({ url }, context);
      expect(calls.filter((args) => args[0] === "curl")).toHaveLength(1);
      const refreshed = await webfetch.execute(
        { url, overwrite_cache: true },
        context,
      );
      expect(calls.filter((args) => args[0] === "curl")).toHaveLength(2);
      expect(first).toContain("Route: default");
      expect(refreshed).toContain("Route: default");
      expect(refreshed).toContain("refreshed page content");
    } finally {
      Reflect.set(Bun, "spawn", originalSpawn);
      server.stop(true);
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it.each([
    ["https://redd.it/1hn44qh", "default"],
    ["https://www.reddit.com/r/OpenAI/comments/1hn44qh/post/", "reddit"],
  ])("does not reuse pre-fix Reddit cache entries for %s (%s)", async (url, routeName) => {
    const tempRoot = await mkdtemp("/tmp/opencode-reddit-cache-test-");
    const cacheDir = join(tempRoot, "cache");
    const legacyPath = join(cacheDir, `${createHash("sha256").update(url).digest("hex")}.json`);
    mkdirSync(cacheDir, { recursive: true });
    const post = fixtureText("reddit/arctic-shift-post-1hn44qh.json").replace(
      '"num_comments": 43',
      '"num_comments": 2',
    );
    const tree = fixtureText("reddit/arctic-shift-tree-1hn44qh.json");
    const requested: string[] = [];
    try {
      writeFileSync(
        legacyPath,
        JSON.stringify({
          url,
          routeName,
          sourceUrl: url,
          content: "stale pre-fix page",
          cachedAt: new Date().toISOString(),
        }),
      );
      Reflect.set(globalThis, "fetch", async (input: string | Request | URL) => {
        const path = inputUrl(input);
        requested.push(path);
        if (path === "https://arctic-shift.photon-reddit.com/api/posts/ids?ids=1hn44qh") {
          return new Response(post);
        }
        if (
          path ===
          "https://arctic-shift.photon-reddit.com/api/comments/tree?link_id=t3_1hn44qh&limit=25000"
        ) {
          return new Response(tree);
        }
        throw new Error(`Unexpected request: ${path}`);
      });
      const { webfetch } = await loadPlugin("http://localhost/searxng", {
        webfetchCacheEnabled: "1",
        webfetchCacheDir: cacheDir,
        webfetchCacheTtlDays: "90",
      });
      const context = buildContext();
      const first = await webfetch.execute({ url }, context);
      expect(first).toContain("Route: reddit\n");
      expect(first).toContain("- Comments extracted: 2");
      expect(first).not.toContain("stale pre-fix page");
      const second = await webfetch.execute({ url }, context);
      expect(second).toContain("Route: reddit/cache");
      expect(requested).toEqual([
        "https://arctic-shift.photon-reddit.com/api/posts/ids?ids=1hn44qh",
        "https://arctic-shift.photon-reddit.com/api/comments/tree?link_id=t3_1hn44qh&limit=25000",
      ]);
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("bypasses generic webfetch cache for arxiv URLs and builds the local library", async () => {
    const tempRoot = await mkdtemp("/tmp/opencode-webfetch-arxiv-bypass-test-");
    const cacheDir = join(tempRoot, "cache");
    const libraryDir = join(tempRoot, "library");
    const arxivUrl = "https://arxiv.org/abs/2401.12345";
    const cachePath = join(cacheDir, `${createHash("sha256").update(arxivUrl).digest("hex")}.json`);

    process.env.WEBFETCH_ARXIV_LIBRARY_DIR = libraryDir;
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(
      cachePath,
      JSON.stringify({
        url: arxivUrl,
        routeName: "default",
        sourceUrl: arxivUrl,
        content: "stale cached arxiv page",
        cachedAt: new Date("2026-03-09T00:00:00Z").toISOString(),
      }),
    );

    try {
      Reflect.set(globalThis, "fetch", async (input: string | Request | URL) => {
        if (inputUrl(input).includes("/api/query")) {
          return new Response(
            `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:arxiv="http://arxiv.org/schemas/atom" xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>http://arxiv.org/abs/2401.12345v3</id>
    <title>Distributionally Robust Receive Combining</title>
    <updated>2025-06-17T20:37:32Z</updated>
    <published>2024-01-22T19:00:00Z</published>
    <author><name>Alice Example</name></author>
    <summary>This article investigates signal estimation in wireless transmission.</summary>
    <category term="eess.SP"/>
  </entry>
</feed>`,
            { status: 200 },
          );
        }
        return new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]), { status: 200 });
      });

      Reflect.set(Bun, "spawn", (args: string[]) => {
        if (args[0] === "pandoc") {
          const outputIndex = args.indexOf("--output");
          const outputPath = outputIndex >= 0 ? args[outputIndex + 1] : undefined;
          if (outputPath !== undefined) {
            writeFileSync(
              outputPath,
              args.includes("--to=gfm") ? "# arxiv markdown\n" : "<html></html>\n",
            );
          }
        }
        return {
          exited: Promise.resolve(0),
          stdout: streamFromText(""),
          stderr: streamFromText(""),
        };
      });

      const { webfetch } = await loadPlugin("http://localhost/searxng", {
        webfetchCacheEnabled: "1",
        webfetchCacheDir: cacheDir,
      });
      const context = buildContext();

      const output = await webfetch.execute(
        {
          url: arxivUrl,
        },
        context,
      );

      expect(output).toContain("Route: arxiv/library");
      expect(output).toContain("Local arXiv library status: built");
      expect(output).not.toContain("stale cached arxiv page");
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("maps repair_metadata through the public tool and rejects combined overwrite_cache", async () => {
    const tempRoot = await mkdtemp("/tmp/opencode-webfetch-arxiv-repair-tool-test-");
    const libraryDir = join(tempRoot, "library");
    const arxivUrl = "https://arxiv.org/abs/2401.12345";
    process.env.WEBFETCH_ARXIV_LIBRARY_DIR = libraryDir;
    const apiXml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:arxiv="http://arxiv.org/schemas/atom" xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>http://arxiv.org/abs/2401.12345v3</id>
    <title>Distributionally Robust Receive Combining</title>
    <updated>2025-06-17T20:37:32Z</updated>
    <published>2024-01-22T19:00:00Z</published>
    <author><name>Alice Example</name></author>
    <summary>This article investigates signal estimation in wireless transmission.</summary>
    <category term="eess.SP"/>
    <arxiv:primary_category term="eess.SP"/>
  </entry>
</feed>`;
    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
    const sourceBytes = new TextEncoder().encode("\\documentclass{article}\nHello.\n");
    const fetchCalls: string[] = [];
    const spawnBefore = Bun.spawn;
    Reflect.set(globalThis, "fetch", async (input: string | Request | URL) => {
      const url = inputUrl(input);
      fetchCalls.push(url);
      if (url.includes("/api/query")) {
        return new Response(apiXml, { status: 200 });
      }
      if (url.includes("/pdf/2401.12345.pdf")) {
        return new Response(pdfBytes, { status: 200 });
      }
      if (url.includes("/e-print/2401.12345")) {
        return new Response(sourceBytes, { status: 200 });
      }
      throw new Error(`unexpected URL ${url}`);
    });
    Reflect.set(Bun, "spawn", (args: string[]) => {
      if (args[0] === "tar" && args[1] === "-tzf") {
        return {
          exited: Promise.resolve(1),
          stdout: streamFromText(""),
          stderr: streamFromText("not a tar"),
        };
      }
      return {
        exited: Promise.resolve(1),
        stdout: streamFromText(""),
        stderr: streamFromText(""),
      };
    });
    try {
      const { webfetch } = await loadPlugin(join(tempRoot, "cache"), {
        webfetchCacheEnabled: "0",
      });
      const context = buildContext();
      const built = await webfetch.execute({ url: arxivUrl }, context);
      expect(built).toContain("Local arXiv library status: built");
      const paperDir = join(libraryDir, "2401.12345");
      const metadataPath = join(paperDir, "metadata.yaml");
      const pdfPath = join(paperDir, "2401.12345.pdf");
      const sourcePath = join(paperDir, "2401.12345_source.tar.gz");
      rmSync(metadataPath);
      fetchCalls.length = 0;
      const repaired = await webfetch.execute(
        { url: arxivUrl, repair_metadata: true },
        context,
      );
      expect(repaired).toContain("Local arXiv library status: repaired");
      expect(repaired).toContain("Primary category: eess.SP");
      expect(fetchCalls).toHaveLength(1);
      expect(fetchCalls[0]).toContain("/api/query");
      expect(existsSync(metadataPath)).toBe(true);
      expect(readFileSync(pdfPath)).toEqual(Buffer.from(pdfBytes));
      expect(readFileSync(sourcePath)).toEqual(Buffer.from(sourceBytes));

      fetchCalls.length = 0;
      const combined = await webfetch.execute(
        { url: arxivUrl, overwrite_cache: true, repair_metadata: true },
        context,
      );
      expect(combined).toContain("cannot be combined");
      expect(fetchCalls).toEqual([]);
    } finally {
      Reflect.set(Bun, "spawn", spawnBefore);
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("routes github URLs through gh handler commands", async () => {
    const issueFixture = fixtureText("github/issue-14460.json");

    Reflect.set(Bun, "spawn", () => ({
      stdout: streamFromText(issueFixture),
      stderr: streamFromText(""),
      exited: Promise.resolve(0),
    }));

    const { webfetch } = await loadPlugin("http://localhost/searxng");
    const context = buildContext();

    const output = await webfetch.execute(
      {
        url: "https://github.com/anomalyco/opencode/issues/8094",
      },
      context,
    );

    expect(output).toContain("Route: github");
    expect(output).toContain('"number":14460');
  });

  function mockGenericTransport(input: {
    statusCode: number;
    contentType: string;
    body: (url: string) => string;
  }): void {
    Reflect.set(
      Bun,
      "spawn",
      (args: string[], options?: { stdin?: { name?: string } }) => {
        if (args[0] === "curl") {
          const outputIndex = args.indexOf("--output");
          const outputPath = args[outputIndex + 1]!;
          const url = args.at(-1)!;
          const body = input.body(url);
          writeFileSync(outputPath, body);
          return {
            stdout: streamFromText(
              curlMetadata(input.statusCode, input.contentType, url, Buffer.byteLength(body)),
            ),
            stderr: streamFromText(""),
            exited: Promise.resolve(0),
          };
        }
        if (args[0] === "w3m") {
          const path = options?.stdin?.name;
          const text = path === undefined ? "" : readFileSync(path, "utf8");
          const stripped = text.replace(/<[^>]+>/g, "");
          return {
            stdout: streamFromText(stripped),
            stderr: streamFromText(""),
            exited: Promise.resolve(0),
          };
        }
        return {
          stdout: streamFromText(""),
          stderr: streamFromText(`unexpected command: ${args[0]}`),
          exited: Promise.resolve(1),
        };
      },
    );
  }

  it("explains arxiv 429 as capacity-related", async () => {
    mockGenericTransport({
      statusCode: 429,
      contentType: "text/plain",
      body: (url) => {
        if (url.includes("/api/query")) {
          return "Rate exceeded.";
        }
        return "<html><body>ArXiv fallback content</body></html>";
      },
    });

    const { webfetch } = await loadPlugin("http://localhost/searxng");
    const context = buildContext();

    const output = await webfetch.execute(
      {
        url: "https://export.arxiv.org/api/query?search_query=all:electron",
      },
      context,
    );

    expect(output).toContain("arXiv API case: `429 Rate exceeded`.");
    expect(output).toContain("ArXiv fallback content");
    expect(output).toContain(
      "Source URL: https://arxiv.org/search/?query=all%3Aelectron&searchtype=all&source=header",
    );
  });

  it("explains arxiv 503 as excessive-use signal", async () => {
    mockGenericTransport({
      statusCode: 503,
      contentType: "text/plain",
      body: (url) => {
        if (url.includes("/api/query")) {
          return "";
        }
        return "";
      },
    });

    const { webfetch } = await loadPlugin("http://localhost/searxng");
    const context = buildContext();

    const output = await webfetch.execute(
      {
        url: "https://export.arxiv.org/api/query?search_query=all:quantum",
      },
      context,
    );

    expect(output).toContain("arXiv API case: `503 Service Unavailable`.");
  });
});
