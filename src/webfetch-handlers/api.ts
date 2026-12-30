import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunCommand } from "./types.ts";

export type HttpFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type ApiHandlerInput = {
  url: URL;
  fetchImpl: HttpFetch;
  runCommand: RunCommand;
  userAgent: string;
};

export type ApiGet = (url: string | URL, absent?: 404) => Promise<Response>;

/** GET requests that throw on every HTTP error except the status the caller names as "absent". */
export function apiGet(
  service: string,
  input: Pick<ApiHandlerInput, "fetchImpl" | "userAgent">,
): ApiGet {
  return async (url, absent) => {
    const response = await input.fetchImpl(url, {
      headers: { "User-Agent": input.userAgent },
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok && response.status !== absent) {
      throw new Error(
        `${service} request failed for ${url} with HTTP ${response.status}: ${(await response.text()).trim()}`,
      );
    }
    return response;
  };
}

export async function htmlToMarkdown(
  html: string,
  runCommand: RunCommand,
  formats: { from: string; to: string } = { from: "html", to: "gfm" },
): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "webfetch-html-"));
  try {
    const path = join(directory, "page.html");
    await writeFile(path, html);
    const converted = await runCommand([
      "pandoc",
      path,
      `--from=${formats.from}`,
      `--to=${formats.to}`,
      "--wrap=none",
    ]);
    if (converted.exitCode !== 0) {
      throw new Error(`HTML conversion failed: ${converted.stderrText.trim()}`);
    }
    return converted.stdoutText;
  } finally {
    await rm(directory, { recursive: true });
  }
}

/**
 * Discussion posts: `$...$` is kept as a formula, and links lose the attributes
 * (such as rel="nofollow") that would make pandoc write them as raw HTML.
 */
export const DISCUSSION_FORMATS = {
  from: "html+tex_math_dollars",
  to: "gfm-raw_html",
} as const;
