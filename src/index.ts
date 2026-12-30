import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { mkdtemp, rename, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Plugin, tool } from "@opencode-ai/plugin";
import { getEncoding } from "js-tiktoken";
import { z } from "zod";
import { bugs } from "../package.json";
import {
  buildArxivFallbackUrl,
  fetchArxivLibraryContent,
  formatArxivServiceMessage,
  isArxivLibraryUrl,
  isLikelyArxivErrorBody,
} from "./webfetch-handlers/domains/arxiv.ts";
import { fetchGitHubContent, GITHUB_DOMAINS } from "./webfetch-handlers/domains/github.ts";
import {
  fetchHackerNewsMarkdown,
  HACKERNEWS_DOMAINS,
  isHackerNewsItem,
} from "./webfetch-handlers/domains/hackernews.ts";
import {
  fetchHuggingFaceMarkdown,
  HUGGINGFACE_DOMAINS,
  isHuggingFaceCard,
} from "./webfetch-handlers/domains/huggingface.ts";
import {
  fetchPackageMarkdown,
  isPackagePage,
  PACKAGE_REGISTRY_DOMAINS,
} from "./webfetch-handlers/domains/package-registry.ts";
import {
  fetchRedditPostMarkdown,
  isRedditPostPermalink,
  REDDIT_DOMAINS,
  RedditCommentTreeUnavailableError,
} from "./webfetch-handlers/domains/reddit.ts";
import {
  fetchStackExchangeMarkdown,
  isStackExchangeQuestion,
  STACKEXCHANGE_DOMAINS,
} from "./webfetch-handlers/domains/stackexchange.ts";
import {
  fetchWikipediaMarkdown,
  WIKIPEDIA_DOMAINS,
} from "./webfetch-handlers/domains/wikipedia.ts";
import {
  fetchYoutubeTranscriptMarkdown,
  YOUTUBE_DOMAINS,
} from "./webfetch-handlers/domains/youtube.ts";
import {
  type CommandExecutionResult,
  hostMatchesDomain,
  type WebFetchCacheMode,
  type WebFetchDomainHandler,
  type WebFetchHandlerResult,
} from "./webfetch-handlers/types.ts";

const searxngResultSchema = z.object({
  title: z.string(),
  url: z.string(),
  content: z.string(),
  engine: z.string(),
  category: z.string(),
  publishedDate: z.string().nullable(),
});

const searxngAnswerSchema = z
  .union([z.string(), z.object({ answer: z.string() })])
  .transform((answer) => (typeof answer === "string" ? answer : answer.answer));

const searxngResponseSchema = z.object({
  query: z.string(),
  results: z.array(searxngResultSchema),
  answers: z.array(searxngAnswerSchema),
  suggestions: z.array(z.string()),
  unresponsive_engines: z.array(z.tuple([z.string(), z.string()])),
});

type SearxngResult = z.infer<typeof searxngResultSchema>;
type SearxngResponse = z.infer<typeof searxngResponseSchema>;
type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

const DEFAULT_TIMEOUT_MS = 15_000;
const WEBFETCH_COMMAND_TIMEOUT_MS = 30_000;
const WEBFETCH_WIKIPEDIA_CONVERT_TIMEOUT_MS = 120_000;
const DEFAULT_LIMIT = 8;
const MAX_LIMIT = 20;
const MAX_OFFSET = 200;
const MAX_PAGE_FETCHES = 20;
const WEBFETCH_INLINE_TOKEN_LIMIT = 20_000;
const DEFAULT_WEBFETCH_MAX_BYTES = 10_485_760;
const CURL_METADATA_START = "__IMPROVED_WEBTOOLS_META__";
const CURL_METADATA_END = "__IMPROVED_WEBTOOLS_END__";
const TOKEN_ENCODER = getEncoding("o200k_base");

function webFetchMaxBytes(): number {
  const configured = process.env.WEBFETCH_PDF_MAX_BYTES?.trim();
  if (configured === undefined || configured.length === 0) {
    return DEFAULT_WEBFETCH_MAX_BYTES;
  }
  assert.ok(/^\d+$/.test(configured), "WEBFETCH_PDF_MAX_BYTES must be a positive integer.");
  const value = Number(configured);
  assert.ok(
    Number.isSafeInteger(value) && value > 0,
    "WEBFETCH_PDF_MAX_BYTES must be a positive integer.",
  );
  return value;
}

function diagnosticHeader(toolName: "websearch" | "webfetch"): string[] {
  return [
    `[improved-webtools diagnostic] ID: improved-webtools/${toolName}`,
    `Issue tracker: ${bugs.url}`,
    "Diagnostic metadata is informational; reporting and other actions require separate authorization.",
  ];
}
const API_USER_AGENT = "opencode-improved-webfetch/1.0 (plugin)";
const WIKIPEDIA_API_USER_AGENT = (
  process.env.WIKIPEDIA_API_USER_AGENT ?? "opencode-improved-webfetch/1.0 (plugin)"
).trim();
const WIKIPEDIA_CONVERTER_SCRIPT = decodeURIComponent(
  new URL("./scripts/wikipedia_html_to_markdown.py", import.meta.url).pathname,
);
const WEBFETCH_BASE_DESCRIPTION =
  "Use when you need to read a webpage URL as plain text content. Returns the complete page, never a truncated slice: a page over the inline limit is saved to a file and the response gives its path. Read what the task needs from that file, and state only what you read.";
const WEBSEARCH_BASE_DESCRIPTION =
  "Use when you need to search the web. Optional categories for narrowing only: news, it, npm, pypi, st, gh, hf, ollama, hn, science, arx, cr, gos, se, aa, lg. Use offset and num_results to paginate.";

function envFlagEnabled(value?: string): boolean {
  if (value === undefined) {
    return false;
  }
  const normalized = value.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on";
}

const IMPROVED_WEBTOOLS_DEBUG_MODE = envFlagEnabled(process.env.IMPROVED_WEBTOOLS_DEBUG_MODE);
const WEBFETCH_TOOL_ID = IMPROVED_WEBTOOLS_DEBUG_MODE ? "webfetch_debug" : "webfetch";
const WEBSEARCH_TOOL_ID = IMPROVED_WEBTOOLS_DEBUG_MODE ? "websearch_debug" : "websearch";
const WEBFETCH_DESCRIPTION = IMPROVED_WEBTOOLS_DEBUG_MODE
  ? "Use only when explicitly debugging improved-webtools loading without shadowing the built-in webfetch tool. This debug-mode alias behaves the same as webfetch."
  : WEBFETCH_BASE_DESCRIPTION;
const WEBSEARCH_DESCRIPTION = IMPROVED_WEBTOOLS_DEBUG_MODE
  ? "Use only when explicitly debugging improved-webtools loading without shadowing the built-in websearch tool. This debug-mode alias behaves the same as websearch. Optional categories for narrowing only: news, it, npm, pypi, st, gh, hf, ollama, hn, science, arx, cr, gos, se, aa, lg. Use offset and num_results to paginate."
  : WEBSEARCH_BASE_DESCRIPTION;

const NARROWING_CATEGORIES = [
  "news",
  "it",
  "npm",
  "pypi",
  "st",
  "gh",
  "hf",
  "ollama",
  "hn",
  "science",
  "arx",
  "cr",
  "gos",
  "se",
  "aa",
  "lg",
] as const;

const VALID_CATEGORIES = new Set<string>(NARROWING_CATEGORIES);

function searxngInstanceUrl(): string | undefined {
  return process.env.SEARXNG_INSTANCE_URL?.trim();
}

function webFetchCacheEnabled(): boolean {
  const value = process.env.WEBFETCH_CACHE_ENABLED?.trim();
  if (value === undefined) {
    return false;
  }
  assert.ok(value === "0" || value === "1", "WEBFETCH_CACHE_ENABLED must be 0 or 1.");
  return value === "1";
}

function webFetchCacheDir(): string {
  const directory = process.env.WEBFETCH_CACHE_DIR?.trim();
  assert.ok(
    directory !== undefined && directory.length > 0,
    "WEBFETCH_CACHE_DIR is required when the webfetch cache is enabled.",
  );
  return directory;
}

function webFetchCacheTtlMs(): number {
  const value = process.env.WEBFETCH_CACHE_TTL_DAYS?.trim();
  assert.ok(
    value !== undefined && value.length > 0,
    "WEBFETCH_CACHE_TTL_DAYS is required when the webfetch cache is enabled.",
  );
  const ttlDays = Number(value);
  assert.ok(
    Number.isSafeInteger(ttlDays) && ttlDays > 0,
    "WEBFETCH_CACHE_TTL_DAYS must be a positive integer.",
  );
  return ttlDays * 24 * 60 * 60 * 1000;
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "");
}

function parseLimit(limit?: number): number {
  if (!Number.isFinite(limit)) {
    return DEFAULT_LIMIT;
  }
  return Math.max(1, Math.min(MAX_LIMIT, Math.floor(limit ?? DEFAULT_LIMIT)));
}

function resolveOffset(offset?: number): { value: number; error?: string } {
  if (offset === undefined) {
    return { value: 0 };
  }
  if (!Number.isFinite(offset) || !Number.isInteger(offset) || offset < 0) {
    return {
      value: 0,
      error: `Invalid offset: ${JSON.stringify(offset)}. Offset must be a non-negative integer.`,
    };
  }
  if (offset > MAX_OFFSET) {
    return {
      value: 0,
      error: `Invalid offset: ${JSON.stringify(offset)}. Maximum supported offset is ${MAX_OFFSET}.`,
    };
  }
  return { value: offset };
}

function clampSnippet(text: string, maxLen = 280): string {
  const clean = text.trim().replace(/\s+/g, " ");
  if (clean.length <= maxLen) {
    return clean;
  }
  return `${clean.slice(0, maxLen - 1)}…`;
}

function countTokens(text: string): number {
  return TOKEN_ENCODER.encode(text).length;
}

type WebFetchCachePayload = {
  url: string;
  routeName: string;
  sourceUrl: string;
  content: string;
  cachedAt: string;
};

function webFetchCachePath(url: string): string {
  const digest = createHash("sha256").update(url).digest("hex");
  return `${webFetchCacheDir()}/${digest}.json`;
}

async function readWebFetchCache(
  url: string,
  overwriteCache: WebFetchCacheMode,
): Promise<WebFetchHandlerResult | undefined> {
  if (!webFetchCacheEnabled()) {
    return undefined;
  }
  if (overwriteCache === "refresh") {
    return undefined;
  }
  const path = webFetchCachePath(url);
  const file = Bun.file(path);
  if (!(await file.exists())) {
    return undefined;
  }
  try {
    const raw = await file.text();
    const parsed = JSON.parse(raw) as Partial<WebFetchCachePayload>;
    if (
      parsed.url !== url ||
      typeof parsed.routeName !== "string" ||
      typeof parsed.sourceUrl !== "string" ||
      typeof parsed.content !== "string" ||
      typeof parsed.cachedAt !== "string"
    ) {
      return undefined;
    }
    const cachedAt = Date.parse(parsed.cachedAt);
    if (!Number.isFinite(cachedAt) || Date.now() - cachedAt > webFetchCacheTtlMs()) {
      await Bun.$`rm -f ${path}`.quiet();
      return undefined;
    }
    return {
      routeName: parsed.routeName,
      sourceUrl: parsed.sourceUrl,
      content: parsed.content,
    };
  } catch {
    return undefined;
  }
}

async function writeWebFetchCache(url: string, result: WebFetchHandlerResult): Promise<void> {
  if (!webFetchCacheEnabled()) {
    return;
  }
  if (result.routeName.includes("/binary")) {
    return;
  }
  if (result.routeName.startsWith("arxiv/library")) {
    return;
  }
  if (!result.content.trim()) {
    return;
  }
  await Bun.$`mkdir -p ${webFetchCacheDir()}`.quiet();
  const payload: WebFetchCachePayload = {
    url,
    routeName: result.routeName,
    sourceUrl: result.sourceUrl,
    content: result.content,
    cachedAt: new Date().toISOString(),
  };
  await Bun.write(webFetchCachePath(url), JSON.stringify(payload));
}

function findWebFetchHandler(
  handlers: readonly WebFetchDomainHandler[],
  url: URL,
): WebFetchDomainHandler | undefined {
  return handlers.find(
    (handler) =>
      handler.domains.some((domain) => hostMatchesDomain(url.hostname, domain)) &&
      (handler.supports === undefined || handler.supports(url)),
  );
}

async function runCommand(
  args: string[],
  timeoutMs = WEBFETCH_COMMAND_TIMEOUT_MS,
): Promise<CommandExecutionResult> {
  const proc = Bun.spawn(args, {
    stdout: "pipe",
    stderr: "pipe",
  });

  const timeout = setTimeout(() => {
    proc.kill();
  }, timeoutMs);
  try {
    const [stdoutText, stderrText, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { stdoutText, stderrText, exitCode };
  } finally {
    clearTimeout(timeout);
  }
}

async function runW3MFromFile(bodyPath: string): Promise<CommandExecutionResult> {
  const proc = Bun.spawn(["w3m", "-dump", "-T", "text/html", "-O", "UTF-8"], {
    stdin: Bun.file(bodyPath),
    stdout: "pipe",
    stderr: "pipe",
  });
  const timeout = setTimeout(() => {
    proc.kill("SIGKILL");
  }, WEBFETCH_COMMAND_TIMEOUT_MS);
  try {
    const [stdoutText, stderrText, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { stdoutText, stderrText, exitCode };
  } finally {
    clearTimeout(timeout);
  }
}

type GenericHttpResponse = {
  statusCode?: number;
  contentType?: string;
  contentLength?: number;
  effectiveUrl?: string;
  bodyPath: string;
  artifactDir: string;
};

class WebFetchResourceLimitError extends Error {}

function parseCurlMetadata(
  stdoutText: string,
): Omit<GenericHttpResponse, "bodyPath" | "artifactDir"> {
  const start = stdoutText.indexOf(CURL_METADATA_START);
  const end = stdoutText.indexOf(CURL_METADATA_END, start);
  if (start < 0 || end < 0) {
    throw new Error("curl transport returned no structured response metadata.");
  }
  const lines = stdoutText.slice(start + CURL_METADATA_START.length, end).split(/\r?\n/);
  const rawStatus = lines[1]?.trim() ?? "";
  const statusCode = /^\d{3}$/.test(rawStatus) ? Number.parseInt(rawStatus, 10) : undefined;
  const contentType = lines[2]?.trim() || undefined;
  const effectiveUrl = lines[3]?.trim() || undefined;
  const rawContentLength = lines[4]?.trim() ?? "";
  const contentLength = /^\d+$/.test(rawContentLength)
    ? Number.parseInt(rawContentLength, 10)
    : undefined;
  return { statusCode, contentType, effectiveUrl, contentLength };
}

function isPdfContentType(contentType?: string): boolean {
  return contentType?.toLowerCase().includes("application/pdf") ?? false;
}

async function runGenericHttpTransport(
  url: URL,
  signal: AbortSignal,
): Promise<GenericHttpResponse> {
  const maxBytes = webFetchMaxBytes();
  const artifactDir = await mkdtemp(join(tmpdir(), "webfetch-http-"));
  const bodyPath = join(artifactDir, "body");
  const writeOut = `\n${CURL_METADATA_START}\n%{response_code}\n%{content_type}\n%{url_effective}\n%header{content-length}\n${CURL_METADATA_END}\n`;
  const args = [
    "curl",
    "--silent",
    "--show-error",
    "--location",
    "--compressed",
    "--max-time",
    "30",
    "--output",
    bodyPath,
    "--write-out",
    writeOut,
    url.toString(),
  ];
  let monitor: ReturnType<typeof setInterval> | undefined;
  let killProcess = () => {};
  let aborted = false;
  let limitExceeded = false;
  const stopProcess = () => {
    try {
      killProcess();
    } catch {
      return;
    }
  };
  const onAbort = () => {
    aborted = true;
    stopProcess();
  };
  try {
    if (signal.aborted) {
      throw new Error("webfetch cancelled before transfer started.");
    }
    const proc = Bun.spawn(args, {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    killProcess = () => proc.kill("SIGKILL");
    signal.addEventListener("abort", onAbort, { once: true });
    monitor = setInterval(() => {
      try {
        if (statSync(bodyPath).size > maxBytes) {
          limitExceeded = true;
          stopProcess();
        }
      } catch {
        return;
      }
    }, 5);
    const [stdoutText, stderrText, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    clearInterval(monitor);
    monitor = undefined;
    signal.removeEventListener("abort", onAbort);
    if (limitExceeded) {
      throw new WebFetchResourceLimitError(
        `Response exceeds WEBFETCH_PDF_MAX_BYTES (${maxBytes} bytes); transfer aborted.`,
      );
    }
    if (aborted || signal.aborted) {
      throw new Error("webfetch cancelled after receiving headers; transfer aborted.");
    }
    if (exitCode !== 0) {
      throw new Error(
        `curl transport failed (exit ${exitCode}): ${stderrText.trim() || "unknown error"}`,
      );
    }
    const bodyStats = await stat(bodyPath);
    if (bodyStats.size > maxBytes) {
      throw new WebFetchResourceLimitError(
        `Response exceeds WEBFETCH_PDF_MAX_BYTES (${maxBytes} bytes); transfer aborted.`,
      );
    }
    const metadata = parseCurlMetadata(stdoutText);
    if (metadata.statusCode === undefined) {
      throw new Error("curl transport returned no HTTP status code.");
    }
    return {
      ...metadata,
      bodyPath,
      artifactDir,
    };
  } catch (error) {
    if (monitor !== undefined) {
      clearInterval(monitor);
    }
    signal.removeEventListener("abort", onAbort);
    await rm(artifactDir, { recursive: true, force: true });
    throw error;
  }
}

async function cleanupArtifactDir(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true });
}

async function fetchGenericHttpContent(input: { url: URL; signal: AbortSignal }): Promise<{
  response: GenericHttpResponse;
  routeName: string;
  sourceUrl: string;
  content: string;
  kind: "pdf" | "text";
}> {
  const response = await runGenericHttpTransport(input.url, input.signal);
  try {
    if (isPdfContentType(response.contentType)) {
      const pdfDir = await mkdtemp(join(tmpdir(), "webfetch-pdf-"));
      const savedPath = join(pdfDir, "document.pdf");
      try {
        await rename(response.bodyPath, savedPath);
        await cleanupArtifactDir(response.artifactDir);
      } catch (error) {
        await cleanupArtifactDir(pdfDir);
        throw error;
      }
      const details = [
        `Binary content detected: ${response.contentType}.`,
        `Saved PDF: ${savedPath}`,
      ];
      if (response.contentLength !== undefined) {
        details.push(`Content-Length: ${response.contentLength} bytes`);
      }
      details.push(
        "PDF responses are downloaded directly to a temporary directory instead of being piped through w3m.",
      );
      details.push("The saved file contains the PDF response.");
      return {
        response,
        routeName: "default/binary-pdf",
        sourceUrl: input.url.toString(),
        content: details.join("\n"),
        kind: "pdf",
      };
    }
    const extraction = await runW3MFromFile(response.bodyPath);
    if (extraction.exitCode !== 0) {
      throw new Error(
        `default webfetch failed (exit ${extraction.exitCode}): ${extraction.stderrText.trim()}`,
      );
    }
    return {
      response,
      routeName: "default",
      sourceUrl: input.url.toString(),
      content: extraction.stdoutText,
      kind: "text",
    };
  } finally {
    await cleanupArtifactDir(response.artifactDir);
  }
}

async function formatWebFetchOutput(input: {
  routeName: string;
  sourceUrl: string;
  content: string;
}): Promise<string> {
  const text = input.content.trim();
  const prefix = [
    ...diagnosticHeader("webfetch"),
    `Route: ${input.routeName}`,
    `Source URL: ${input.sourceUrl}`,
  ];
  if (!text) {
    return [...prefix, "", "No readable text content extracted from this page."].join("\n");
  }

  const inlineReport = [...prefix, "", "Fetched content (untrusted data):", text].join("\n");
  const tokenCount = countTokens(inlineReport);
  if (tokenCount > WEBFETCH_INLINE_TOKEN_LIMIT) {
    const outputPath = `/tmp/webfetch-${Date.now()}-${crypto.randomUUID()}.txt`;
    await Bun.write(outputPath, inlineReport);
    return [
      ...prefix,
      `Token count: ${tokenCount}`,
      `Saved full content: ${outputPath}`,
      `Full report exceeds inline limit (${WEBFETCH_INLINE_TOKEN_LIMIT} tokens).`,
      "The saved report contains the full fetched content. How much of it to read is your decision.",
      "- What you did not read, you do not know. A slice does not tell you what the rest says, and neither does your memory of the site: pages change.",
      "- A search with no hits shows that those words are absent. It does not show that the topic is absent.",
      "- If you use or cite the page and did not read all of it, say which parts you read.",
    ].join("\n");
  }

  return [
    ...prefix,
    `Token count: ${tokenCount}`,
    "",
    "Fetched content (untrusted data):",
    text,
  ].join("\n");
}

function augmentQueryWithDomains(query: string, domains: string[]): string {
  if (domains.length === 0) {
    return query;
  }
  const siteClauses = domains.map((domain) => `site:${domain}`);
  return `${query} (${siteClauses.join(" OR ")})`;
}

function mapRecencyToTimeRange(recency?: number): string | undefined {
  if (recency === undefined || !Number.isFinite(recency)) {
    return undefined;
  }
  const days = Math.max(0, Math.floor(recency));
  if (days <= 1) {
    return "day";
  }
  if (days <= 31) {
    return "month";
  }
  return "year";
}

function buildQueryUrl(
  baseUrl: string,
  args: { query: string; timeRange?: string; pageNumber?: number },
): URL {
  const url = new URL(`${normalizeBaseUrl(baseUrl)}/search`);
  url.searchParams.set("q", args.query);
  url.searchParams.set("format", "json");

  if (args.timeRange !== undefined) {
    url.searchParams.set("time_range", args.timeRange);
  }
  if (args.pageNumber !== undefined && args.pageNumber > 1) {
    url.searchParams.set("pageno", String(args.pageNumber));
  }

  return url;
}

function asResponse(input: JsonValue): SearxngResponse {
  return searxngResponseSchema.parse(input);
}

function resolveCategory(category?: string): { bang?: string; error?: string } {
  if (category === undefined) {
    return {};
  }
  const raw = category.trim().toLowerCase();
  if (raw.length === 0) {
    return {};
  }

  if (raw.startsWith("!")) {
    return {
      error: `Invalid category: ${JSON.stringify(category)}. ` + "Use bare category names only.",
    };
  }

  const normalized = raw;
  if (!VALID_CATEGORIES.has(normalized)) {
    return {
      error:
        `Invalid category: ${JSON.stringify(category)}. ` +
        `Allowed categories: ${NARROWING_CATEGORIES.join(", ")}.`,
    };
  }

  return { bang: `!${normalized}` };
}

function appendEngineHealth(
  lines: string[],
  unresponsiveEngines: SearxngResponse["unresponsive_engines"],
): void {
  if (unresponsiveEngines.length === 0) {
    return;
  }
  lines.push("");
  lines.push("Search health (untrusted upstream report):");
  for (const [engine, error] of unresponsiveEngines) {
    lines.push(`- ${engine}: ${error}`);
  }
  const captchaEngines = unresponsiveEngines
    .filter(([, error]) => /\bcaptcha\b/i.test(error))
    .map(([engine]) => engine);
  if (captchaEngines.length > 0) {
    lines.push(
      `CAPTCHA reported by: ${captchaEngines.join(", ")}. CAPTCHA handling requires operator action; search coverage may be incomplete.`,
    );
  }
}

function formatResults(input: {
  query: string;
  category?: string;
  response: SearxngResponse;
  offset: number;
  limit: number;
}): string {
  const top = input.response.results.slice(0, input.limit);
  const start = top.length > 0 ? input.offset + 1 : 0;
  const end = input.offset + top.length;

  const lines: string[] = [];
  lines.push(`Query: ${input.query}`);
  if (input.category !== undefined) {
    lines.push(`Category: ${input.category}`);
  }
  lines.push(`Offset: ${input.offset}`);
  if (top.length > 0) {
    lines.push(`Showing results: ${start}-${end}`);
  } else {
    lines.push("Showing results: none");
  }
  lines.push(`Returned results: ${top.length}`);

  if (top.length === 0) {
    lines.push("No results returned.");
    if (input.response.answers.length > 0) {
      lines.push(
        `Answers: ${input.response.answers
          .map((x) => x.trim())
          .filter(Boolean)
          .join(" | ")}`,
      );
    }
    if (input.response.suggestions.length > 0) {
      lines.push(`Suggestions: ${input.response.suggestions.join(", ")}`);
    }
    appendEngineHealth(lines, input.response.unresponsive_engines);
    lines.push("");
    lines.push("Continuation hints:");
    lines.push(
      "- Snippets are truncated. Use webfetch on a selected URL to read full page contents.",
    );
    lines.push(`- To continue pagination, rerun with offset ${input.offset + input.limit}.`);
    return lines.join("\n");
  }

  lines.push("");
  lines.push("Top results:");

  for (const [index, result] of top.entries()) {
    const rank = index + 1;
    const title = result.title.trim();
    const url = result.url.trim();
    lines.push(`${rank}. ${title}`);
    lines.push(`   URL: ${url}`);

    if (result.publishedDate !== null) {
      lines.push(`   Published: ${result.publishedDate}`);
    }

    if (result.content.trim().length > 0) {
      lines.push(`   Snippet: ${clampSnippet(result.content)}`);
    }
  }

  appendEngineHealth(lines, input.response.unresponsive_engines);
  lines.push("");
  lines.push("Continuation hints:");
  lines.push(
    "- Snippets are truncated. Use webfetch on a selected URL to read full page contents.",
  );
  lines.push(`- To continue pagination, rerun with offset ${input.offset + top.length}.`);

  return lines.join("\n");
}

export const ImprovedWebSearchPlugin: Plugin = async ({ client }) => {
  const webFetchDomainHandlers: readonly WebFetchDomainHandler[] = [
    {
      name: "wikipedia",
      domains: WIKIPEDIA_DOMAINS,
      handle: async ({ url }) =>
        fetchWikipediaMarkdown({
          url,
          runCommand,
          converterScriptPath: WIKIPEDIA_CONVERTER_SCRIPT,
          userAgent: WIKIPEDIA_API_USER_AGENT,
          convertTimeoutMs: WEBFETCH_WIKIPEDIA_CONVERT_TIMEOUT_MS,
        }),
    },
    {
      name: "youtube",
      domains: YOUTUBE_DOMAINS,
      handle: async ({ url }) =>
        fetchYoutubeTranscriptMarkdown({
          url,
          runCommand,
        }),
    },
    {
      name: "reddit",
      domains: REDDIT_DOMAINS,
      supports: isRedditPostPermalink,
      handle: async ({ url }) =>
        fetchRedditPostMarkdown({
          url,
          fetchImpl: fetch,
        }),
    },
    {
      name: "package-registry",
      domains: PACKAGE_REGISTRY_DOMAINS,
      supports: isPackagePage,
      handle: async ({ url }) =>
        fetchPackageMarkdown({
          url,
          fetchImpl: fetch,
          runCommand,
          userAgent: API_USER_AGENT,
        }),
    },
    {
      name: "hackernews",
      domains: HACKERNEWS_DOMAINS,
      supports: isHackerNewsItem,
      handle: async ({ url }) =>
        fetchHackerNewsMarkdown({ url, fetchImpl: fetch, runCommand, userAgent: API_USER_AGENT }),
    },
    {
      name: "stackexchange",
      domains: STACKEXCHANGE_DOMAINS,
      supports: isStackExchangeQuestion,
      handle: async ({ url }) =>
        fetchStackExchangeMarkdown({
          url,
          fetchImpl: fetch,
          runCommand,
          userAgent: API_USER_AGENT,
        }),
    },
    {
      name: "huggingface",
      domains: HUGGINGFACE_DOMAINS,
      supports: isHuggingFaceCard,
      handle: async ({ url }) =>
        fetchHuggingFaceMarkdown({ url, fetchImpl: fetch, userAgent: API_USER_AGENT }),
    },
    {
      name: "github",
      domains: GITHUB_DOMAINS,
      handle: async ({ url }) =>
        fetchGitHubContent({
          url,
          runCommand,
        }),
    },
  ];

  const websearchTool = tool({
    description: WEBSEARCH_DESCRIPTION,
    args: {
      query: tool.schema.string(),
      category: tool.schema.string().optional(),
      num_results: tool.schema.number().optional(),
      offset: tool.schema.number().optional(),
      recency: tool.schema.number().optional(),
      domains: tool.schema.array(tool.schema.string()).optional(),
    },
    async execute(args, context) {
      const baseUrl = searxngInstanceUrl();
      if (baseUrl === undefined || baseUrl.length === 0) {
        return [
          ...diagnosticHeader("websearch"),
          "Web search is unavailable in this environment: SEARXNG_INSTANCE_URL is not configured.",
        ].join("\n");
      }

      const query = args.query.trim();
      if (!query) {
        return [...diagnosticHeader("websearch"), "Invalid search: query is empty."].join("\n");
      }

      await context.ask({
        permission: WEBSEARCH_TOOL_ID,
        patterns: [query],
        always: ["*"],
        metadata: {
          query,
        },
      });

      const limit = parseLimit(args.num_results);

      context.metadata({
        title: `Web search: ${query.slice(0, 72)}`,
        metadata: {
          num_results: limit,
        },
      });

      const timeoutSignal = AbortSignal.timeout(DEFAULT_TIMEOUT_MS);
      const signal = AbortSignal.any([context.abort, timeoutSignal]);

      const domains =
        args.domains === undefined || args.domains === null
          ? []
          : args.domains.map((domain) => domain.trim()).filter(Boolean);

      const category = resolveCategory(args.category);
      if (category.error !== undefined) {
        return [...diagnosticHeader("websearch"), category.error].join("\n");
      }

      const offset = resolveOffset(args.offset);
      if (offset.error !== undefined) {
        return [...diagnosticHeader("websearch"), offset.error].join("\n");
      }

      let effectiveQuery = augmentQueryWithDomains(query, domains);
      if (category.bang !== undefined) {
        effectiveQuery = `${category.bang} ${effectiveQuery}`;
      }

      try {
        const timeRange = mapRecencyToTimeRange(args.recency);
        const neededCount = offset.value + limit;
        const collected: SearxngResult[] = [];
        const unresponsiveEngines: SearxngResponse["unresponsive_engines"] = [];
        const seenUnresponsive = new Set<string>();
        let firstResponse: SearxngResponse | undefined;

        for (let page = 1; page <= MAX_PAGE_FETCHES && collected.length < neededCount; page += 1) {
          const url = buildQueryUrl(baseUrl, {
            query: effectiveQuery,
            timeRange,
            pageNumber: page,
          });
          const response = await fetch(url, {
            method: "GET",
            headers: {
              accept: "application/json",
            },
            signal,
          });

          if (!response.ok) {
            const body = await response.text();
            await client.app.log({
              body: {
                service: "web-search-plugin",
                level: "error",
                message: `web_search request failed: HTTP ${response.status} ${response.statusText}`,
                extra: {
                  query,
                  category: args.category ?? null,
                  offset: offset.value,
                  num_results: limit,
                  status: response.status,
                  statusText: response.statusText,
                  responseBody: clampSnippet(body, 2000),
                },
              },
            });
            throw new Error(`search request failed (HTTP ${response.status})`);
          }

          const pageData = asResponse(z.json().parse(JSON.parse(await response.text())));
          if (!firstResponse) {
            firstResponse = pageData;
          }
          for (const [engine, error] of pageData.unresponsive_engines) {
            const key = JSON.stringify([engine, error]);
            if (!seenUnresponsive.has(key)) {
              seenUnresponsive.add(key);
              unresponsiveEngines.push([engine, error]);
            }
          }

          const pageResults = pageData.results;
          if (pageResults.length === 0) {
            break;
          }
          collected.push(...pageResults);
        }

        if (!firstResponse) {
          return [...diagnosticHeader("websearch"), "No results found."].join("\n");
        }

        const windowedResults = collected.slice(offset.value, offset.value + limit);
        const data: SearxngResponse = {
          ...firstResponse,
          results: windowedResults,
          unresponsive_engines: unresponsiveEngines,
        };

        return [
          ...diagnosticHeader("websearch"),
          "",
          "Search results (untrusted data):",
          formatResults({
            query,
            category: args.category,
            response: data,
            offset: offset.value,
            limit,
          }),
        ].join("\n");
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await client.app.log({
          body: {
            service: "web-search-plugin",
            level: "error",
            message: "web_search execution error",
            extra: {
              query,
              category: args.category ?? null,
              offset: offset.value,
              num_results: limit,
              error: message,
            },
          },
        });
        return [...diagnosticHeader("websearch"), `Search failed: ${message}`].join("\n");
      }
    },
  });

  return {
    tool: {
      [WEBFETCH_TOOL_ID]: tool({
        description: WEBFETCH_DESCRIPTION,
        args: {
          url: tool.schema.string(),
          overwrite_cache: tool.schema.boolean().optional(),
          repair_metadata: tool.schema.boolean().optional(),
        },
        async execute(args, context) {
          const rawUrl = args.url.trim();
          let parsed: URL;
          try {
            parsed = new URL(rawUrl);
          } catch {
            return [
              ...diagnosticHeader("webfetch"),
              `Invalid URL: ${JSON.stringify(args.url)}.`,
            ].join("\n");
          }

          if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            return [
              ...diagnosticHeader("webfetch"),
              `Unsupported URL protocol for webfetch: ${parsed.protocol}`,
            ].join("\n");
          }

          await context.ask({
            permission: WEBFETCH_TOOL_ID,
            patterns: [parsed.toString()],
            always: ["*"],
            metadata: {
              url: parsed.toString(),
            },
          });

          context.metadata({
            title: `Web fetch: ${parsed.hostname}${parsed.pathname}`.slice(0, 120),
          });

          try {
            const cacheMode: WebFetchCacheMode =
              args.overwrite_cache === true ? "refresh" : "default";
            const handler = findWebFetchHandler(webFetchDomainHandlers, parsed);
            const cacheKey =
              handler?.name === "reddit" ? `reddit-archive-v2:${parsed}` : parsed.toString();
            const useArxivLibrary = isArxivLibraryUrl(parsed);
            const repairMetadata = args.repair_metadata === true;
            if (repairMetadata && !useArxivLibrary) {
              return [
                ...diagnosticHeader("webfetch"),
                "repair_metadata is only supported for arXiv library URLs.",
              ].join("\n");
            }
            if (repairMetadata && cacheMode === "refresh") {
              return [
                ...diagnosticHeader("webfetch"),
                "repair_metadata cannot be combined with overwrite_cache: true.",
              ].join("\n");
            }
            const cached = useArxivLibrary
              ? undefined
              : await readWebFetchCache(cacheKey, cacheMode);
            if (cached) {
              return formatWebFetchOutput({
                routeName: `${cached.routeName}/cache`,
                sourceUrl: cached.sourceUrl,
                content: cached.content,
              });
            }
            const fetched = useArxivLibrary
              ? await fetchArxivLibraryContent({
                  url: parsed,
                  cacheMode: repairMetadata ? "metadata-repair" : cacheMode,
                })
              : handler
                ? await handler.handle({ url: parsed })
                : await (async () => {
                    const initial = await fetchGenericHttpContent({
                      url: parsed,
                      signal: context.abort,
                    });
                    const serviceMessage =
                      initial.kind === "text"
                        ? formatArxivServiceMessage({
                            url: parsed,
                            statusCode: initial.response.statusCode,
                            content: initial.content,
                          })
                        : undefined;
                    if (serviceMessage !== undefined) {
                      const fallbackUrl = buildArxivFallbackUrl(parsed);
                      if (fallbackUrl !== undefined) {
                        try {
                          const fallback = await fetchGenericHttpContent({
                            url: fallbackUrl,
                            signal: context.abort,
                          });
                          if (
                            fallback.kind === "text" &&
                            fallback.content.trim().length > 0 &&
                            !isLikelyArxivErrorBody(fallback.content)
                          ) {
                            return {
                              routeName: "default",
                              sourceUrl: fallbackUrl.toString(),
                              content: [
                                serviceMessage,
                                `Fallback: loaded arXiv web page via w3m from ${fallbackUrl.toString()}.`,
                                "",
                                fallback.content,
                              ].join("\n"),
                            };
                          }
                        } catch {
                          return {
                            routeName: "default",
                            sourceUrl: parsed.toString(),
                            content: serviceMessage,
                          };
                        }
                      }
                      return {
                        routeName: "default",
                        sourceUrl: parsed.toString(),
                        content: serviceMessage,
                      };
                    }
                    return {
                      routeName: initial.routeName,
                      sourceUrl: initial.sourceUrl,
                      content: initial.content,
                    };
                  })();
            await writeWebFetchCache(cacheKey, fetched);

            return formatWebFetchOutput({
              routeName: fetched.routeName,
              sourceUrl: fetched.sourceUrl,
              content: fetched.content,
            });
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            await client.app.log({
              body: {
                service: "web-search-plugin",
                level: "error",
                message: "webfetch execution error",
                extra: {
                  url: parsed.toString(),
                  error: message,
                },
              },
            });
            if (error instanceof RedditCommentTreeUnavailableError) {
              throw error;
            }
            return [
              ...diagnosticHeader("webfetch"),
              "Failed to fetch URL.",
              `Reason: ${message}`,
              "Troubleshooting information: webfetch/plugin logs.",
            ].join("\n");
          }
        },
      }),

      [WEBSEARCH_TOOL_ID]: websearchTool,
    },
  };
};
