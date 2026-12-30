import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  extractArxivIdFromUrl,
  fetchArxivLibraryContent,
  formatArxivServiceMessage,
  isLikelyArxivErrorBody,
} from "@webfetch-handlers/domains/arxiv.ts";
import { buildGitHubCommandPlan, fetchGitHubContent } from "@webfetch-handlers/domains/github.ts";
import {
  fetchPackageMarkdown,
  isPackagePage,
} from "@webfetch-handlers/domains/package-registry.ts";
import {
  fetchRedditPostMarkdown,
  isRedditPostPermalink,
} from "@webfetch-handlers/domains/reddit.ts";
import { fetchWikipediaMarkdown } from "@webfetch-handlers/domains/wikipedia.ts";
import { fetchYoutubeTranscriptMarkdown } from "@webfetch-handlers/domains/youtube.ts";
import { z } from "zod";

function fixtureText(relativePath: string): string {
  const path = new URL(`../../fixtures/real/${relativePath}`, import.meta.url);
  return readFileSync(path, "utf8");
}

const githubIssueSchema = z
  .object({
    number: z.number(),
    state: z.string(),
    title: z.string(),
    comments: z.array(z.json()),
  })
  .passthrough();

function fixtureJson(relativePath: string): z.infer<ReturnType<typeof z.json>> {
  return z.json().parse(JSON.parse(fixtureText(relativePath)));
}

function inputUrl(input: string | Request | URL): string {
  if (typeof input === "string") {
    return input;
  }
  if (input instanceof URL) {
    return input.href;
  }
  return input.url;
}

function arxivLibraryFixture() {
  const apiXml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:arxiv="http://arxiv.org/schemas/atom" xmlns="http://www.w3.org/2005/Atom">
<entry>
  <id>http://arxiv.org/abs/2401.12345v3</id>
  <title>Distributionally Robust Receive Combining</title>
  <updated>2025-06-17T20:37:32Z</updated>
  <published>2024-01-22T19:00:00Z</published>
  <author><name>Alice Example</name></author>
  <author><name>Bob Example</name></author>
  <summary>This article investigates signal estimation in wireless transmission.</summary>
  <category term="eess.SP"/>
  <arxiv:primary_category term="eess.SP"/>
  <arxiv:doi>10.1234/example</arxiv:doi>
  <arxiv:journal_ref>Example Journal 2025</arxiv:journal_ref>
</entry>
</feed>`;
  const fetchCalls: string[] = [];

  const fetchImpl = Object.assign(
    async (input: string | Request | URL) => {
      const url = inputUrl(input);
      fetchCalls.push(url);
      if (url.includes("/api/query")) {
        return new Response(apiXml, { status: 200 });
      }
      if (url.includes("/pdf/2401.12345.pdf")) {
        return new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]), { status: 200 });
      }
      if (url.includes("/e-print/2401.12345")) {
        return new Response(
          "\\documentclass{article}\n\\begin{document}\nHello arXiv.\n\\end{document}\n",
          {
            status: 200,
          },
        );
      }
      return new Response("unexpected", { status: 404, statusText: "Not Found" });
    },
    { preconnect: () => {} },
  );

  const runCommand = async (args: string[]) => {
    if (args[0] === "tar") {
      return { stdoutText: "", stderrText: "not a gzip archive", exitCode: 1 };
    }
    if (args[0] === "pandoc") {
      const outputIndex = args.indexOf("--output");
      const outputPath = outputIndex >= 0 ? args[outputIndex + 1] : undefined;
      if (outputPath !== undefined) {
        const content = args.includes("--to=gfm")
          ? "# Distributionally Robust Receive Combining\n\nHello arXiv.\n"
          : "<html><body><h1>Distributionally Robust Receive Combining</h1></body></html>\n";
        writeFileSync(outputPath, content);
      }
      return { stdoutText: "", stderrText: "", exitCode: 0 };
    }
    return { stdoutText: "", stderrText: "unexpected command", exitCode: 1 };
  };

  return { fetchCalls, fetchImpl, runCommand };
}

describe("webfetch handler modules", () => {
  const originalFetch = globalThis.fetch;
  const originalSpawn = Bun.spawn;

  beforeEach(() => {
    globalThis.fetch = originalFetch;
    Reflect.set(Bun, "spawn", originalSpawn);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    Reflect.set(Bun, "spawn", originalSpawn);
  });

  it("builds github issue plans and fetches via runner with real gh fixture output", async () => {
    const issueFixture = fixtureText("github/issue-14460.json");
    const plan = buildGitHubCommandPlan(
      new URL("https://github.com/anomalyco/opencode/issues/8094"),
    );
    expect(plan.args).toEqual([
      "gh",
      "issue",
      "view",
      "8094",
      "--repo",
      "anomalyco/opencode",
      "--json",
      "number,title,body,author,comments,state,url,labels",
    ]);

    const output = await fetchGitHubContent({
      url: new URL("https://github.com/anomalyco/opencode/issues/8094"),
      runCommand: async () => ({ stdoutText: issueFixture, stderrText: "", exitCode: 0 }),
    });

    expect(output.routeName).toBe("github");
    expect(output.sourceUrl).toBe("https://github.com/anomalyco/opencode/issues/8094");
    const parsed = githubIssueSchema.parse(JSON.parse(output.content));
    expect(parsed.number).toBe(14460);
    expect(parsed.state).toBe("OPEN");
    expect(typeof parsed.title).toBe("string");
    expect(Array.isArray(parsed.comments)).toBe(true);
  });

  it("builds github command plans across all supported URL scopes", () => {
    const cases: Array<{
      url: string;
      args: string[];
      sourceUrl: string;
    }> = [
      {
        url: "https://github.com/anomalyco/opencode/pull/144",
        args: ["gh", "pr", "view", "144", "--repo", "anomalyco/opencode", "--comments"],
        sourceUrl: "https://github.com/anomalyco/opencode/pull/144",
      },
      {
        url: "https://github.com/anomalyco/opencode/blob/main/packages/opencode/src/index.ts",
        args: [
          "gh",
          "api",
          "repos/anomalyco/opencode/contents/packages/opencode/src/index.ts",
          "-f",
          "ref=main",
          "-H",
          "Accept: application/vnd.github.raw+json",
        ],
        sourceUrl: "https://github.com/anomalyco/opencode/blob/main/packages/opencode/src/index.ts",
      },
      {
        url: "https://github.com/anomalyco/opencode/commit/27c8fa5",
        args: ["gh", "api", "repos/anomalyco/opencode/commits/27c8fa5"],
        sourceUrl: "https://github.com/anomalyco/opencode/commit/27c8fa5",
      },
      {
        url: "https://github.com/anomalyco/opencode/releases",
        args: ["gh", "release", "list", "--repo", "anomalyco/opencode", "--limit", "20"],
        sourceUrl: "https://github.com/anomalyco/opencode/releases",
      },
      {
        url: "https://github.com/anomalyco/opencode/issues",
        args: ["gh", "issue", "list", "--repo", "anomalyco/opencode", "--limit", "30"],
        sourceUrl: "https://github.com/anomalyco/opencode/issues",
      },
      {
        url: "https://github.com/anomalyco/opencode/pulls",
        args: ["gh", "pr", "list", "--repo", "anomalyco/opencode", "--limit", "30"],
        sourceUrl: "https://github.com/anomalyco/opencode/pulls",
      },
      {
        url: "https://github.com/anomalyco/opencode",
        args: ["gh", "repo", "view", "anomalyco/opencode", "--readme"],
        sourceUrl: "https://github.com/anomalyco/opencode",
      },
      {
        url: "https://github.com/anomalyco",
        args: ["gh", "search", "repos", "anomalyco", "--limit", "20"],
        sourceUrl: "https://github.com/anomalyco",
      },
    ];

    for (const testCase of cases) {
      const plan = buildGitHubCommandPlan(new URL(testCase.url));
      expect(plan).toEqual({
        args: testCase.args,
        sourceUrl: testCase.sourceUrl,
      });
    }
  });

  it("renders the nested Arctic Shift sample with a consistent reported count", async () => {
    const postFixture = fixtureText("reddit/arctic-shift-post-1hn44qh.json").replace(
      '"num_comments": 43',
      '"num_comments": 2',
    );
    const treeFixture = fixtureText("reddit/arctic-shift-tree-1hn44qh.json");
    const requestedUrls: string[] = [];
    const fetchImpl = async (input: string | URL | Request) => {
      const url = new URL(inputUrl(input));
      requestedUrls.push(url.toString());
      if (url.pathname === "/api/posts/ids") {
        return new Response(postFixture, { status: 200 });
      }
      if (url.pathname === "/api/comments/tree") {
        return new Response(treeFixture, { status: 200 });
      }
      return new Response("unexpected Arctic Shift endpoint", { status: 404 });
    };

    const output = await fetchRedditPostMarkdown({
      url: new URL(
        "https://www.reddit.com/r/OpenAI/comments/1hn44qh/anyone_else_excited_for_o3_mini_release/",
      ),
      fetchImpl,
    });

    expect(requestedUrls).toEqual([
      "https://arctic-shift.photon-reddit.com/api/posts/ids?ids=1hn44qh",
      "https://arctic-shift.photon-reddit.com/api/comments/tree?link_id=t3_1hn44qh&limit=25000",
    ]);
    expect(output.routeName).toBe("reddit");
    expect(output.content).toContain("- Comments reported by post: 2");
    expect(output.content).toContain("not verified against the live Reddit thread");
    expect(output.content).toContain("- Comments extracted: 2");
    expect(output.content).toContain("- u/AssistanceLeather513 (score -12):");
    expect(output.content).toContain("  - u/indiegameplus (score 10):");
  });

  it("selects the Reddit handler only for post permalinks", () => {
    for (const url of [
      "https://www.reddit.com/r/OpenAI/comments/1hn44qh/post/",
      "https://www.reddit.com/comments/1HN44QH?utm_source=share",
      "https://old.reddit.com/comments/1hn44qh/post/",
      "https://redd.it/1hn44qh/",
    ]) {
      expect(isRedditPostPermalink(new URL(url))).toBe(true);
    }
    for (const url of [
      "https://www.reddit.com/r/OpenAI",
      "https://www.reddit.com/comments/",
      "https://www.reddit.com/comments/not-an-id",
      "https://redd.it/",
      "https://redd.it/1hn44qh/extra",
      "https://example.org/comments/1hn44qh",
    ]) {
      expect(isRedditPostPermalink(new URL(url))).toBe(false);
    }
  });

  it("rejects an Arctic Shift tree with collapsed comments", async () => {
    const postFixture = fixtureText("reddit/arctic-shift-post-1hn44qh.json");
    const treeFixture = fixtureText("reddit/arctic-shift-tree-collapsed-1hn44qh.json");
    const fetchImpl = async (input: string | URL | Request) => {
      const url = new URL(inputUrl(input));
      return new Response(url.pathname === "/api/posts/ids" ? postFixture : treeFixture, {
        status: 200,
      });
    };

    const error = await fetchRedditPostMarkdown({
      url: new URL("https://www.reddit.com/r/OpenAI/comments/1hn44qh/post/"),
      fetchImpl,
    }).then(
      () => {
        throw new Error("Collapsed tree was accepted");
      },
      (error: unknown) => error,
    );
    expect(error).toBeInstanceOf(Error);
    expect(error).toHaveProperty(
      "message",
      "Arctic Shift collapsed 3 Reddit comments. The complete tree is unavailable.",
    );
  });

  it("selects the package handler only for package and version pages", () => {
    const accepted = [
      "https://www.npmjs.com/package/saxes",
      "https://www.npmjs.com/package/@babel/core/v/8.1.9",
      "https://pypi.org/project/markdownify/",
      "https://pypi.org/project/markdownify/1.2.4/",
      "https://crates.io/crates/fastrand/2.5.0",
    ];
    const rejected = [
      "https://www.npmjs.com/search?q=xml",
      "https://www.npmjs.com/package/@babel",
      "https://pypi.org/user/someone/",
      "https://crates.io/crates/fastrand/2.5.0/dependencies",
    ];
    expect(accepted.map((url) => isPackagePage(new URL(url)))).toEqual(accepted.map(() => true));
    expect(rejected.map((url) => isPackagePage(new URL(url)))).toEqual(rejected.map(() => false));
  });

  it("renders package pages from real registry responses", async () => {
    const root = "package-registry";
    const crate = "https://crates.io/api/v1/crates/fastrand";
    const responses: Record<string, string> = {
      "https://registry.npmjs.org/saxes": `${root}/npm-saxes.json`,
      "https://pypi.org/pypi/markdownify/1.2.4/json": `${root}/pypi-markdownify-1.2.4.json`,
      [crate]: `${root}/crates-fastrand.json`,
      [`${crate}/2.5.0/dependencies`]: `${root}/crates-fastrand-2.5.0-dependencies.json`,
      [`${crate}/2.5.0/readme`]: `${root}/crates-fastrand-2.5.0-readme.html`,
    };
    const render = async (url: string) =>
      fetchPackageMarkdown({
        url: new URL(url),
        fetchImpl: async (input) => {
          const path = responses[inputUrl(input)];
          return path === undefined
            ? new Response("Not Found", { status: 404 })
            : new Response(fixtureText(path));
        },
        runCommand: async (args) => ({
          stdoutText: `converted ${readFileSync(args[1] as string, "utf8").includes("nofollow")}`,
          stderrText: "",
          exitCode: 0,
        }),
        userAgent: "test-agent/1.0",
      });

    const npm = await render("https://www.npmjs.com/package/saxes");
    expect(npm.routeName).toBe("npm");
    expect(npm.content).toContain("# saxes 6.0.0 (npm)");
    expect(npm.content).toContain("- Published: 2021-11-07T19:06:31.264Z");
    expect(npm.content).toContain("- xmlchars ^2.2.0");
    expect(npm.content).toContain("# saxes\n");

    const pypi = await render("https://pypi.org/project/markdownify/1.2.4/");
    expect(pypi.routeName).toBe("pypi");
    expect(pypi.content).toContain("# markdownify 1.2.4 (PyPI)");
    expect(pypi.content).toContain("- License: OSI Approved :: MIT License");
    expect(pypi.content).toContain("- beautifulsoup4<5,>=4.9");

    const crates = await render("https://crates.io/crates/fastrand");
    expect(crates.routeName).toBe("crates");
    expect(crates.content).toContain("# fastrand 2.5.0 (crates.io)");
    expect(crates.content).toContain("- rand ^0.10 (dev)");
    expect(crates.content).toContain("## README\n\nconverted false");

    expect(render("https://crates.io/crates/fastrand/99.0.0")).rejects.toThrow(
      "crates.io has no version 99.0.0 of fastrand",
    );
    expect(render("https://pypi.org/project/absent/")).rejects.toThrow("HTTP 404: Not Found");
  });

  it("extracts youtube captions from real yt-dlp subtitle fixture", async () => {
    const calls: string[][] = [];
    const listSubs = fixtureText("youtube/dQw4w9WgXcQ.list-subs.txt");
    const vtt = fixtureText("youtube/dQw4w9WgXcQ.en.vtt");

    const output = await fetchYoutubeTranscriptMarkdown({
      url: new URL("https://youtu.be/dQw4w9WgXcQ"),
      runCommand: async (args) => {
        calls.push(args);

        if (args.includes("--list-subs")) {
          return { stdoutText: listSubs, stderrText: "", exitCode: 0 };
        }

        if (args.includes("--write-subs")) {
          const outputIndex = args.indexOf("-o");
          const template = outputIndex >= 0 ? args[outputIndex + 1] : undefined;
          if (template !== undefined) {
            const slash = template.lastIndexOf("/");
            const dir = slash >= 0 ? template.slice(0, slash) : ".";
            await Bun.$`mkdir -p ${dir}`.quiet();
            await Bun.write(`${dir}/dQw4w9WgXcQ.en.vtt`, vtt);
          }
          return {
            stdoutText: fixtureText("youtube/dQw4w9WgXcQ.write-subs.out"),
            stderrText: "",
            exitCode: 0,
          };
        }

        return { stdoutText: "", stderrText: "unexpected", exitCode: 1 };
      },
    });

    expect(calls.some((args) => args.includes("--list-subs"))).toBe(true);
    expect(calls.some((args) => args.includes("--write-subs"))).toBe(true);
    expect(output.routeName).toBe("youtube");
    const transcript = output.content
      .split("\n")
      .filter((line) => /^\d{2}:\d{2}:\d{2} /.test(line));
    expect(transcript.slice(0, 2)).toEqual(["00:00:00 [Music]", "00:00:18 We're no strangers to"]);
    expect(output.content).not.toContain("Kind: captions");
  });

  it("passes an optional yt-dlp cookies file to youtube commands", async () => {
    const originalCookiesFile = process.env.YTDLP_COOKIES_FILE;
    process.env.YTDLP_COOKIES_FILE = "/tmp/test-youtube-cookies.txt";
    const calls: string[][] = [];

    try {
      const output = await fetchYoutubeTranscriptMarkdown({
        url: new URL("https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
        runCommand: async (args) => {
          calls.push(args);
          return {
            stdoutText: "",
            stderrText: `cannot load ${args.at(args.indexOf("--cookies") + 1)}: video unavailable`,
            exitCode: 1,
          };
        },
      });

      expect(calls).toHaveLength(1);
      expect(calls[0]).toContain("--cookies");
      expect(calls[0]).toContain("/tmp/test-youtube-cookies.txt");
      expect(output.content).toContain("cannot load [YTDLP_COOKIES_FILE]: video unavailable");
      expect(output.content).not.toContain("test-youtube-cookies");
      expect(calls[0]?.indexOf("--cookies")).toBeGreaterThan(calls[0]?.indexOf("yt-dlp") ?? -1);
    } finally {
      if (originalCookiesFile === undefined) {
        delete process.env.YTDLP_COOKIES_FILE;
      } else {
        process.env.YTDLP_COOKIES_FILE = originalCookiesFile;
      }
    }
  });

  it("falls back to whisper transcript path using real whisper fixture text", async () => {
    const calls: string[][] = [];
    const listSubs = fixtureText("youtube/dQw4w9WgXcQ.list-subs.txt");
    const whisperText = fixtureText("youtube/dQw4w9WgXcQ.whisper.txt");

    const output = await fetchYoutubeTranscriptMarkdown({
      url: new URL("https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
      runCommand: async (args) => {
        calls.push(args);

        if (args.includes("--list-subs")) {
          return { stdoutText: listSubs, stderrText: "", exitCode: 0 };
        }

        if (args.includes("--write-subs")) {
          return {
            stdoutText: fixtureText("youtube/dQw4w9WgXcQ.write-subs.out"),
            stderrText: "",
            exitCode: 0,
          };
        }

        if (args.includes("-x") && args.includes("--audio-format")) {
          const outputIndex = args.indexOf("-o");
          const template = outputIndex >= 0 ? args[outputIndex + 1] : undefined;
          if (template !== undefined) {
            const audioPath = template.replace("%(id)s.%(ext)s", "dQw4w9WgXcQ.mp3");
            mkdirSync(dirname(audioPath), { recursive: true });
            writeFileSync(audioPath, "mp3 fixture bytes");
          }
          return {
            stdoutText: fixtureText("youtube/dQw4w9WgXcQ.download-audio.out"),
            stderrText: fixtureText("youtube/dQw4w9WgXcQ.download-audio.err"),
            exitCode: 0,
          };
        }

        if (args[0] === "uvx" && args.includes("whisper")) {
          const outputDirIndex = args.indexOf("--output_dir");
          const outputDir = outputDirIndex >= 0 ? args[outputDirIndex + 1] : undefined;
          if (outputDir !== undefined) {
            mkdirSync(outputDir, { recursive: true });
            writeFileSync(join(outputDir, "dQw4w9WgXcQ.txt"), whisperText);
          }
          return {
            stdoutText: fixtureText("youtube/dQw4w9WgXcQ.whisper.out"),
            stderrText: fixtureText("youtube/dQw4w9WgXcQ.whisper.err"),
            exitCode: 0,
          };
        }

        return { stdoutText: "", stderrText: "unexpected", exitCode: 1 };
      },
    });

    expect(calls.some((args) => args.includes("--list-subs"))).toBe(true);
    expect(calls.some((args) => args.includes("--write-subs"))).toBe(true);
    expect(calls.some((args) => args.includes("-x") && args.includes("--audio-format"))).toBe(true);
    expect(calls.some((args) => args[0] === "uvx" && args.includes("whisper"))).toBe(true);
    expect(output.routeName).toBe("youtube");
    expect(output.content).toContain("Source: Whisper transcription (English)");
    expect(output.content).toContain("Never gonna let you down");
  });

  it("fetches wikipedia parse API then converts through external script runner using real parse fixture", async () => {
    const parseFixture = fixtureJson("wikipedia/parse-fourier-transform.json");
    const converted = fixtureText("wikipedia/fourier-transform.converted.md");

    const fetchCalls: Array<{ url: string; userAgent?: string }> = [];
    Reflect.set(globalThis, "fetch", async (input: string | Request | URL, init?: RequestInit) => {
      fetchCalls.push({
        url: inputUrl(input),
        userAgent: new Headers(init?.headers).get("user-agent") ?? undefined,
      });
      return new Response(JSON.stringify(parseFixture), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const runCalls: string[][] = [];
    const output = await fetchWikipediaMarkdown({
      url: new URL("https://en.wikipedia.org/wiki/Fourier_transform"),
      userAgent: "test-agent",
      converterScriptPath: "/tmp/mock_converter.py",
      convertTimeoutMs: 120000,
      runCommand: async (args) => {
        runCalls.push(args);
        return {
          stdoutText: converted,
          stderrText: "",
          exitCode: 0,
        };
      },
    });

    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0]?.url).toContain("/w/api.php?action=parse");
    expect(fetchCalls[0]?.userAgent).toBe("test-agent");
    expect(runCalls).toHaveLength(1);
    expect(runCalls[0]?.[0]).toBe("uvx");
    expect(runCalls[0]).toContain("python");
    expect(runCalls[0]).toContain("/tmp/mock_converter.py");
    expect(output.routeName).toBe("wikipedia");
    expect(output.sourceUrl).toBe("https://en.wikipedia.org/wiki/Fourier_transform");
    expect(output.content).toContain("# Fourier transform");
    expect(output.content).toContain("In [mathematics](https://en.wikipedia.org/wiki/Mathematics");
  });

  it("supports wikipedia index.php title URLs and normalizes source URL", async () => {
    const parseFixture = fixtureJson("wikipedia/parse-wave-equation.json");
    const converted = fixtureText("wikipedia/wave-equation.converted.md");
    Reflect.set(
      globalThis,
      "fetch",
      async () =>
        new Response(JSON.stringify(parseFixture), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );

    const output = await fetchWikipediaMarkdown({
      url: new URL("https://en.wikipedia.org/w/index.php?title=Wave_equation"),
      userAgent: "test-agent",
      converterScriptPath: "/tmp/mock_converter.py",
      convertTimeoutMs: 120000,
      runCommand: async () => ({
        stdoutText: converted,
        stderrText: "",
        exitCode: 0,
      }),
    });

    expect(output.routeName).toBe("wikipedia");
    expect(output.sourceUrl).toBe("https://en.wikipedia.org/wiki/Wave_equation");
    expect(output.content).toContain("# Wave equation");
    expect(output.content).toContain("The **wave equation** is a second-order linear");
  });

  it("returns subtitle-discovery failure report with real bot-check stderr fixture", async () => {
    const botCheckError = fixtureText("youtube/8S0FDjFBj8o.list-subs.err");
    const output = await fetchYoutubeTranscriptMarkdown({
      url: new URL("https://www.youtube.com/watch?v=8S0FDjFBj8o"),
      runCommand: async (args) => {
        if (args.includes("--list-subs")) {
          return {
            stdoutText: fixtureText("youtube/8S0FDjFBj8o.list-subs.out"),
            stderrText: botCheckError,
            exitCode: 1,
          };
        }
        return { stdoutText: "", stderrText: "", exitCode: 0 };
      },
    });

    expect(output.routeName).toBe("youtube");
    expect(output.content).toContain("Transcript extraction failed at subtitle discovery.");
    expect(output.content).toContain("Sign in to confirm you’re not a bot");
  });

  it("returns audio-stage failure report using real yt-dlp stderr fixture text", async () => {
    const listSubs = fixtureText("youtube/dQw4w9WgXcQ.list-subs.txt");
    const audioErr = fixtureText("youtube/dQw4w9WgXcQ.download-audio.err");
    const output = await fetchYoutubeTranscriptMarkdown({
      url: new URL("https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
      runCommand: async (args) => {
        if (args.includes("--list-subs")) {
          return { stdoutText: listSubs, stderrText: "", exitCode: 0 };
        }
        if (args.includes("--write-subs")) {
          return { stdoutText: "", stderrText: "", exitCode: 0 };
        }
        if (args.includes("-x") && args.includes("--audio-format")) {
          return { stdoutText: "", stderrText: audioErr, exitCode: 1 };
        }
        return { stdoutText: "", stderrText: "", exitCode: 0 };
      },
    });

    expect(output.routeName).toBe("youtube");
    expect(output.content).toContain("Transcript extraction failed at audio download stage.");
    expect(output.content).toContain("Reason:");
  });

  it("throws for unsupported wikipedia URL shapes", () => {
    expect(
      fetchWikipediaMarkdown({
        url: new URL("https://en.wikipedia.org/"),
        userAgent: "test-agent",
        converterScriptPath: "/tmp/mock_converter.py",
        convertTimeoutMs: 120000,
        runCommand: async () => ({ stdoutText: "", stderrText: "", exitCode: 0 }),
      }),
    ).rejects.toThrow("unsupported wikipedia URL shape");
  });

  it("throws for wikipedia parse API error payloads from real API fixture", () => {
    const missingPage = fixtureJson("wikipedia/parse-missing-page.json");
    Reflect.set(
      globalThis,
      "fetch",
      async () =>
        new Response(JSON.stringify(missingPage), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );

    expect(
      fetchWikipediaMarkdown({
        url: new URL("https://en.wikipedia.org/wiki/Does_Not_Exist"),
        userAgent: "test-agent",
        converterScriptPath: "/tmp/mock_converter.py",
        convertTimeoutMs: 120000,
        runCommand: async () => ({ stdoutText: "", stderrText: "", exitCode: 0 }),
      }),
    ).rejects.toThrow("wikipedia parse API error");
  });

  it("distinguishes arxiv service errors from ordinary prose", () => {
    const url = new URL("https://export.arxiv.org/api/query");
    for (const content of ["Rate exceeded", " RATE EXCEEDED. "]) {
      expect(formatArxivServiceMessage({ url, content })).toContain("429 Rate exceeded");
      expect(isLikelyArxivErrorBody(content)).toBe(true);
    }
    expect(isLikelyArxivErrorBody("Service unavailable.")).toBe(true);
    expect(isLikelyArxivErrorBody("Service temporarily unavailable.")).toBe(true);
    for (const content of ["Rate exceeded expectations", "Service unavailable analysis"]) {
      expect(formatArxivServiceMessage({ url, content })).toBeUndefined();
      expect(isLikelyArxivErrorBody(content)).toBe(false);
    }
  });

  it("normalizes arxiv IDs across supported URL shapes", () => {
    expect(extractArxivIdFromUrl(new URL("https://arxiv.org/abs/2401.12345v3"))).toBe("2401.12345");
    expect(extractArxivIdFromUrl(new URL("https://arxiv.org/pdf/2401.12345.pdf"))).toBe(
      "2401.12345",
    );
    expect(extractArxivIdFromUrl(new URL("https://arxiv.org/src/hep-th/9901001v2"))).toBe(
      "hep-th/9901001",
    );
    expect(extractArxivIdFromUrl(new URL("https://arxiv.org/abs/math.GT/0309136v1"))).toBe(
      "math.GT/0309136",
    );
    expect(extractArxivIdFromUrl(new URL("https://arxiv.org/html/2401.12345v1"))).toBe(
      "2401.12345",
    );
    expect(extractArxivIdFromUrl(new URL("https://example.com/abs/2401.12345"))).toBeUndefined();
    expect(
      extractArxivIdFromUrl(new URL("https://arxiv.org/abs/%2e%2e%2f%2e%2e%2ftmp%2fpwn")),
    ).toBeUndefined();
  });

  it("builds the arxiv local library, records last access, and refreshes on demand", async () => {
    const libraryDir = (await Bun.$`mktemp -d /tmp/improved-webtools-arxiv-XXXXXX`.text()).trim();
    const { fetchCalls, fetchImpl, runCommand } = arxivLibraryFixture();

    try {
      const first = await fetchArxivLibraryContent({
        cacheMode: "default",
        url: new URL("https://arxiv.org/abs/2401.12345v3"),
        libraryDir,
        fetchImpl,
        runCommand,
        now: new Date("2026-03-09T00:00:00Z"),
      });

      expect(first.routeName).toBe("arxiv/library");
      expect(first.content).toContain("Local arXiv library status: built");
      expect(first.content).toContain("Last accessed: 2026-03-09T00:00:00.000Z");
      expect(first.content).toContain(
        `Source archive file: ${join(libraryDir, "2401.12345", "2401.12345_source.tar.gz")}`,
      );
      expect(first.content).toContain(
        `Markdown file: ${join(libraryDir, "2401.12345", "2401.12345.md")}`,
      );
      expect(first.content).toContain(
        `HTML file: ${join(libraryDir, "2401.12345", "2401.12345.html")}`,
      );

      const paperDir = join(libraryDir, "2401.12345");
      const metadataPath = join(paperDir, "metadata.yaml");
      const summaryPath = join(paperDir, "SUMMARY.md");
      const markdownPath = join(paperDir, "2401.12345.md");
      const htmlPath = join(paperDir, "2401.12345.html");

      expect(readFileSync(metadataPath, "utf8")).toContain(
        'last_accessed_at: "2026-03-09T00:00:00.000Z"',
      );
      expect(readFileSync(metadataPath, "utf8")).toContain("processing_notes:");
      expect(readFileSync(metadataPath, "utf8")).toContain(
        "Source payload was not a tar archive; wrote raw source bytes to a .tex fallback",
      );
      expect(readFileSync(summaryPath, "utf8")).toContain(
        "Distributionally Robust Receive Combining",
      );
      expect(readFileSync(markdownPath, "utf8")).toContain(
        "# Distributionally Robust Receive Combining",
      );
      expect(readFileSync(htmlPath, "utf8")).toContain("<html>");

      const fetchCountAfterBuild = fetchCalls.length;
      const second = await fetchArxivLibraryContent({
        cacheMode: "default",
        url: new URL("https://arxiv.org/pdf/2401.12345.pdf"),
        libraryDir,
        fetchImpl,
        runCommand,
        now: new Date("2026-03-10T00:00:00Z"),
      });

      expect(second.content).toContain("Local arXiv library status: hit");
      expect(second.content).toContain("Last accessed: 2026-03-10T00:00:00.000Z");
      expect(second.content).toContain("Authors: Alice Example, Bob Example");
      expect(second.content).toContain("Published: 2024-01-22T19:00:00Z");
      expect(fetchCalls.length).toBe(fetchCountAfterBuild);
      expect(readFileSync(metadataPath, "utf8")).toContain(
        'last_accessed_at: "2026-03-10T00:00:00.000Z"',
      );

      const staleFilePath = join(paperDir, "source", "stale.tex");
      writeFileSync(staleFilePath, "stale artifact");
      expect(existsSync(staleFilePath)).toBe(true);

      const refreshed = await fetchArxivLibraryContent({
        cacheMode: "refresh",
        url: new URL("https://arxiv.org/src/2401.12345"),
        libraryDir,
        fetchImpl,
        runCommand,
        now: new Date("2026-03-11T00:00:00Z"),
      });

      expect(refreshed.content).toContain("Local arXiv library status: refreshed");
      expect(fetchCalls.length).toBeGreaterThan(fetchCountAfterBuild);
      expect(readFileSync(metadataPath, "utf8")).toContain('cache_status: "refreshed"');
      expect(readFileSync(metadataPath, "utf8")).toContain(
        'last_accessed_at: "2026-03-11T00:00:00.000Z"',
      );
      expect(existsSync(staleFilePath)).toBe(false);
    } finally {
      rmSync(libraryDir, { recursive: true, force: true });
    }
  });

  it("parses namespace-aware Atom fields exactly once into the persisted record and derived outputs", async () => {
    const libraryDir = (await Bun.$`mktemp -d /tmp/improved-webtools-arxiv-XXXXXX`.text()).trim();
    const apiXml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:arxiv="http://arxiv.org/schemas/atom" xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>http://arxiv.org/abs/2401.12345v3</id>
    <title>A &amp;lt; B &#x3B1;</title>
    <updated>2025-06-17T20:37:32Z</updated>
    <published>2024-01-22T19:00:00Z</published>
    <author><name>Alice Example</name><affiliation>Department of Examples</affiliation></author>
    <author><name>Bob Example</name></author>
    <summary>Entity &amp;amp; affiliation fixture.</summary>
    <category term="math.AG"/>
    <category term="math.NT"/>
    <arxiv:primary_category term="math.NT"/>
    <arxiv:doi>10.1000/entity</arxiv:doi>
    <arxiv:journal_ref>Journal of Entity Decoding</arxiv:journal_ref>
  </entry>
</feed>`;
    const fetchCalls: string[] = [];
    const fetchImpl = Object.assign(
      async (input: string | Request | URL) => {
        const url = inputUrl(input);
        fetchCalls.push(url);
        if (url.includes("/api/query")) {
          return new Response(apiXml, { status: 200 });
        }
        if (url.includes("/pdf/2401.12345.pdf")) {
          return new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]), { status: 200 });
        }
        if (url.includes("/e-print/2401.12345")) {
          return new Response("\\documentclass{article}\nHello.\n", { status: 200 });
        }
        return new Response("unexpected", { status: 404, statusText: "Not Found" });
      },
      { preconnect: () => {} },
    );
    const runCommand = async (args: string[]) => {
      if (args[0] === "tar") {
        return { stdoutText: "", stderrText: "not a tar", exitCode: 1 };
      }
      return { stdoutText: "", stderrText: "", exitCode: 1 };
    };
    try {
      const result = await fetchArxivLibraryContent({
        cacheMode: "default",
        url: new URL("https://arxiv.org/abs/2401.12345v3"),
        libraryDir,
        fetchImpl,
        runCommand,
        now: new Date("2026-04-01T00:00:00Z"),
      });
      expect(result.content).toContain("Authors: Alice Example, Bob Example");
      expect(result.content).toContain("Title: A &lt; B α");
      expect(result.content).toContain("Primary category: math.NT");
      expect(result.content).toContain("DOI: 10.1000/entity");
      expect(result.content).toContain("Journal reference: Journal of Entity Decoding");
      const paperDir = join(libraryDir, "2401.12345");
      const metadata = readFileSync(join(paperDir, "metadata.yaml"), "utf8");
      expect(metadata).toContain('title: "A &lt; B α"');
      expect(metadata).toContain('primary_category: "math.NT"');
      expect(metadata).toContain('  - "Alice Example"');
      expect(metadata).toContain('parser_provenance: "saxes-yaml-v1"');
      expect(readFileSync(join(paperDir, "SUMMARY.md"), "utf8")).toContain(
        "- Primary category: math.NT",
      );
      const bibtex = readFileSync(join(paperDir, "2401.12345.bib"), "utf8");
      expect(bibtex).toContain("title = {A &lt; B α}");
      expect(bibtex).toContain("primaryClass = {math.NT}");
      expect(bibtex).toContain("doi = {10.1000/entity}");

      fetchCalls.length = 0;
      const reread = await fetchArxivLibraryContent({
        cacheMode: "default",
        url: new URL("https://arxiv.org/pdf/2401.12345v3.pdf"),
        libraryDir,
        fetchImpl,
        runCommand,
        now: new Date("2026-04-02T00:00:00Z"),
      });
      expect(reread.content).toContain("Local arXiv library status: hit");
      expect(reread.content).toContain("Authors: Alice Example, Bob Example");
      expect(reread.content).toContain("Title: A &lt; B α");
      expect(reread.content).toContain("Primary category: math.NT");
      expect(reread.content).toContain("DOI: 10.1000/entity");
      expect(reread.content).toContain("Journal reference: Journal of Entity Decoding");
      expect(fetchCalls).toEqual([]);
      expect(readFileSync(join(paperDir, "metadata.yaml"), "utf8")).toContain(
        'last_accessed_at: "2026-04-02T00:00:00.000Z"',
      );
      expect(readFileSync(join(paperDir, "SUMMARY.md"), "utf8")).toContain(
        "- Primary category: math.NT",
      );
      expect(readFileSync(join(paperDir, "2401.12345.bib"), "utf8")).toContain(
        "primaryClass = {math.NT}",
      );
    } finally {
      rmSync(libraryDir, { recursive: true, force: true });
    }
  });

  it("preserves YAML extensions/comments and repairs legacy metadata without re-downloading artifacts", async () => {
    const libraryDir = (await Bun.$`mktemp -d /tmp/improved-webtools-arxiv-XXXXXX`.text()).trim();
    const { fetchCalls, fetchImpl, runCommand } = arxivLibraryFixture();
    try {
      await fetchArxivLibraryContent({
        cacheMode: "default",
        url: new URL("https://arxiv.org/abs/2401.12345"),
        libraryDir,
        fetchImpl,
        runCommand,
        now: new Date("2026-04-01T00:00:00Z"),
      });
      const paperDir = join(libraryDir, "2401.12345");
      const metadataPath = join(paperDir, "metadata.yaml");
      const summaryPath = join(paperDir, "SUMMARY.md");
      const bibtexPath = join(paperDir, "2401.12345.bib");
      const pdfPath = join(paperDir, "2401.12345.pdf");
      const sourcePath = join(paperDir, "2401.12345_source.tar.gz");
      const markdownPath = join(paperDir, "2401.12345.md");
      const htmlPath = join(paperDir, "2401.12345.html");
      const built = readFileSync(metadataPath, "utf8");
      writeFileSync(metadataPath, `# keep-comment\ncustom_extension: "keep-value"\n${built}`);

      fetchCalls.length = 0;
      const hit = await fetchArxivLibraryContent({
        cacheMode: "default",
        url: new URL("https://arxiv.org/pdf/2401.12345.pdf"),
        libraryDir,
        fetchImpl,
        runCommand,
        now: new Date("2026-04-02T00:00:00Z"),
      });
      expect(hit.content).toContain("Local arXiv library status: hit");
      expect(fetchCalls).toEqual([]);
      const afterHit = readFileSync(metadataPath, "utf8");
      expect(afterHit).toContain("# keep-comment");
      expect(afterHit).toContain('custom_extension: "keep-value"');
      expect(afterHit).toContain('last_accessed_at: "2026-04-02T00:00:00.000Z"');

      const legacy = afterHit
        .replace(/^parser_provenance:.*\n/m, "")
        .replace(/^primary_category:.*$/m, 'primary_category: "math.AG"')
        .replace(/^title:.*$/m, 'title: "Legacy &amp; Wrong Title"')
        .replace(/^authors:\n(?:  - .*\n)+/m, 'authors:\n  - "Wrong Author"\n');
      writeFileSync(metadataPath, legacy);
      writeFileSync(summaryPath, "stale summary\n");
      writeFileSync(bibtexPath, "stale bibtex\n");
      const pdfBefore = readFileSync(pdfPath);
      const sourceBefore = readFileSync(sourcePath);
      const markdownBefore = readFileSync(markdownPath);
      const htmlBefore = readFileSync(htmlPath);

      fetchCalls.length = 0;
      const repaired = await fetchArxivLibraryContent({
        cacheMode: "default",
        url: new URL("https://arxiv.org/abs/2401.12345"),
        libraryDir,
        fetchImpl,
        runCommand,
        now: new Date("2026-04-03T00:00:00Z"),
      });
      expect(repaired.content).toContain("Local arXiv library status: repaired");
      expect(repaired.content).toContain("Authors: Alice Example, Bob Example");
      expect(repaired.content).toContain("Primary category: eess.SP");
      expect(repaired.content).toContain("Title: Distributionally Robust Receive Combining");
      expect(repaired.content).toContain("DOI: 10.1234/example");
      expect(repaired.content).toContain("Journal reference: Example Journal 2025");
      expect(fetchCalls).toHaveLength(1);
      expect(fetchCalls[0]).toContain("/api/query");
      const repairedYaml = readFileSync(metadataPath, "utf8");
      expect(repairedYaml).toContain("# keep-comment");
      expect(repairedYaml).toContain('custom_extension: "keep-value"');
      expect(repairedYaml).toContain('primary_category: "eess.SP"');
      expect(repairedYaml).toContain('title: "Distributionally Robust Receive Combining"');
      expect(repairedYaml).toContain("  - Alice Example");
      expect(repairedYaml).toContain("  - Bob Example");
      expect(repairedYaml).toContain('doi: "10.1234/example"');
      expect(repairedYaml).toContain('journal_ref: "Example Journal 2025"');
      expect(repairedYaml).toContain("parser_provenance: saxes-yaml-v1");
      const repairedSummary = readFileSync(summaryPath, "utf8");
      expect(repairedSummary).toContain("- Primary category: eess.SP");
      expect(repairedSummary).toContain("- Authors: Alice Example, Bob Example");
      const repairedBibtex = readFileSync(bibtexPath, "utf8");
      expect(repairedBibtex).toContain("author = {Alice Example and Bob Example}");
      expect(repairedBibtex).toContain("primaryClass = {eess.SP}");
      expect(repairedBibtex).toContain("doi = {10.1234/example}");
      expect(repairedBibtex).toContain("journal = {Example Journal 2025}");
      expect(readFileSync(pdfPath)).toEqual(pdfBefore);
      expect(readFileSync(sourcePath)).toEqual(sourceBefore);
      expect(readFileSync(markdownPath)).toEqual(markdownBefore);
      expect(readFileSync(htmlPath)).toEqual(htmlBefore);

      fetchCalls.length = 0;
      const second = await fetchArxivLibraryContent({
        cacheMode: "default",
        url: new URL("https://arxiv.org/abs/2401.12345"),
        libraryDir,
        fetchImpl,
        runCommand,
        now: new Date("2026-04-04T00:00:00Z"),
      });
      expect(second.content).toContain("Local arXiv library status: hit");
      expect(second.content).toContain("Authors: Alice Example, Bob Example");
      expect(second.content).toContain("Title: Distributionally Robust Receive Combining");
      expect(second.content).toContain("Primary category: eess.SP");
      expect(second.content).toContain("DOI: 10.1234/example");
      expect(second.content).toContain("Journal reference: Example Journal 2025");
      expect(fetchCalls).toEqual([]);

      writeFileSync(metadataPath, legacy);
      const legacyBytes = readFileSync(metadataPath);
      const summaryBefore = readFileSync(summaryPath);
      const bibtexBefore = readFileSync(bibtexPath);
      const pdfBeforeOffline = readFileSync(pdfPath);
      const sourceBeforeOffline = readFileSync(sourcePath);
      const markdownBeforeOffline = readFileSync(markdownPath);
      const htmlBeforeOffline = readFileSync(htmlPath);
      const failingFetchCalls: string[] = [];
      const failingFetch = Object.assign(
        async (input: string | Request | URL) => {
          failingFetchCalls.push(inputUrl(input));
          throw new Error("offline");
        },
        { preconnect: () => {} },
      );
      const offlineFailure = await fetchArxivLibraryContent({
        cacheMode: "default",
        url: new URL("https://arxiv.org/abs/2401.12345"),
        libraryDir,
        fetchImpl: failingFetch,
        runCommand,
        now: new Date("2026-04-05T00:00:00Z"),
      }).then(
        () => {
          throw new Error("Legacy metadata repaired without Atom");
        },
        (error: unknown) => error,
      );
      expect(offlineFailure).toBeInstanceOf(Error);
      expect(failingFetchCalls).toHaveLength(1);
      expect(failingFetchCalls[0]).toContain("/api/query");
      expect(readFileSync(metadataPath)).toEqual(legacyBytes);
      expect(readFileSync(summaryPath)).toEqual(summaryBefore);
      expect(readFileSync(bibtexPath)).toEqual(bibtexBefore);
      expect(readFileSync(pdfPath)).toEqual(pdfBeforeOffline);
      expect(readFileSync(sourcePath)).toEqual(sourceBeforeOffline);
      expect(readFileSync(markdownPath)).toEqual(markdownBeforeOffline);
      expect(readFileSync(htmlPath)).toEqual(htmlBeforeOffline);
    } finally {
      rmSync(libraryDir, { recursive: true, force: true });
    }
  });

  it("keeps default full build when metadata.yaml is missing but accepted artifacts exist", async () => {
    const libraryDir = (await Bun.$`mktemp -d /tmp/improved-webtools-arxiv-XXXXXX`.text()).trim();
    const { fetchCalls, fetchImpl, runCommand } = arxivLibraryFixture();
    try {
      await fetchArxivLibraryContent({
        cacheMode: "default",
        url: new URL("https://arxiv.org/abs/2401.12345"),
        libraryDir,
        fetchImpl,
        runCommand,
        now: new Date("2026-04-01T00:00:00Z"),
      });
      const paperDir = join(libraryDir, "2401.12345");
      const metadataPath = join(paperDir, "metadata.yaml");
      rmSync(metadataPath);
      fetchCalls.length = 0;
      const rebuilt = await fetchArxivLibraryContent({
        cacheMode: "default",
        url: new URL("https://arxiv.org/abs/2401.12345"),
        libraryDir,
        fetchImpl,
        runCommand,
        now: new Date("2026-04-02T00:00:00Z"),
      });
      expect(rebuilt.content).toContain("Local arXiv library status: built");
      expect(fetchCalls.some((url) => url.includes("/api/query"))).toBe(true);
      expect(fetchCalls.some((url) => url.includes("/pdf/"))).toBe(true);
      expect(fetchCalls.some((url) => url.includes("/e-print/"))).toBe(true);
      expect(readFileSync(metadataPath, "utf8")).toContain('cache_status: "built"');
    } finally {
      rmSync(libraryDir, { recursive: true, force: true });
    }
  });

  it("repairs missing, malformed and schema-invalid metadata only with metadata-repair mode", async () => {
    const libraryDir = (await Bun.$`mktemp -d /tmp/improved-webtools-arxiv-XXXXXX`.text()).trim();
    const { fetchCalls, fetchImpl, runCommand } = arxivLibraryFixture();
    try {
      await fetchArxivLibraryContent({
        cacheMode: "default",
        url: new URL("https://arxiv.org/abs/2401.12345"),
        libraryDir,
        fetchImpl,
        runCommand,
        now: new Date("2026-04-01T00:00:00Z"),
      });
      const paperDir = join(libraryDir, "2401.12345");
      const metadataPath = join(paperDir, "metadata.yaml");
      const pdfPath = join(paperDir, "2401.12345.pdf");
      const sourcePath = join(paperDir, "2401.12345_source.tar.gz");
      const pdfBefore = readFileSync(pdfPath);
      const sourceBefore = readFileSync(sourcePath);

      rmSync(metadataPath);
      fetchCalls.length = 0;
      const repairedMissing = await fetchArxivLibraryContent({
        cacheMode: "metadata-repair",
        url: new URL("https://arxiv.org/abs/2401.12345"),
        libraryDir,
        fetchImpl,
        runCommand,
        now: new Date("2026-04-02T00:00:00Z"),
      });
      expect(repairedMissing.content).toContain("Local arXiv library status: repaired");
      expect(repairedMissing.content).toContain("Primary category: eess.SP");
      expect(fetchCalls).toHaveLength(1);
      expect(fetchCalls[0]).toContain("/api/query");
      expect(readFileSync(metadataPath, "utf8")).toContain('parser_provenance: "saxes-yaml-v1"');
      expect(readFileSync(pdfPath)).toEqual(pdfBefore);
      expect(readFileSync(sourcePath)).toEqual(sourceBefore);

      const malformed = 'title: "unterminated\n';
      writeFileSync(metadataPath, malformed);
      fetchCalls.length = 0;
      await expect(
        fetchArxivLibraryContent({
          cacheMode: "default",
          url: new URL("https://arxiv.org/abs/2401.12345"),
          libraryDir,
          fetchImpl,
          runCommand,
          now: new Date("2026-04-03T00:00:00Z"),
        }),
      ).rejects.toMatchObject({ code: "malformed-yaml" });
      expect(fetchCalls).toEqual([]);
      expect(readFileSync(metadataPath, "utf8")).toBe(malformed);

      fetchCalls.length = 0;
      const repairedMalformed = await fetchArxivLibraryContent({
        cacheMode: "metadata-repair",
        url: new URL("https://arxiv.org/abs/2401.12345"),
        libraryDir,
        fetchImpl,
        runCommand,
        now: new Date("2026-04-04T00:00:00Z"),
      });
      expect(repairedMalformed.content).toContain("Local arXiv library status: repaired");
      expect(repairedMalformed.content).toContain("Authors: Alice Example, Bob Example");
      expect(repairedMalformed.content).toContain("Primary category: eess.SP");
      expect(fetchCalls).toHaveLength(1);
      expect(fetchCalls[0]).toContain("/api/query");
      expect(readFileSync(metadataPath, "utf8")).toContain('parser_provenance: "saxes-yaml-v1"');
      expect(readFileSync(join(paperDir, "SUMMARY.md"), "utf8")).toContain(
        "- Primary category: eess.SP",
      );
      expect(readFileSync(join(paperDir, "2401.12345.bib"), "utf8")).toContain(
        "primaryClass = {eess.SP}",
      );
      expect(readFileSync(pdfPath)).toEqual(pdfBefore);
      expect(readFileSync(sourcePath)).toEqual(sourceBefore);

      const schemaInvalid = readFileSync(metadataPath, "utf8").replace(/^  - .*$/m, "  - 42");
      writeFileSync(metadataPath, schemaInvalid);
      fetchCalls.length = 0;
      const repairedSchemaInvalid = await fetchArxivLibraryContent({
        cacheMode: "metadata-repair",
        url: new URL("https://arxiv.org/abs/2401.12345"),
        libraryDir,
        fetchImpl,
        runCommand,
        now: new Date("2026-04-04T12:00:00Z"),
      });
      expect(repairedSchemaInvalid.content).toContain("Local arXiv library status: repaired");
      expect(repairedSchemaInvalid.content).toContain("Authors: Alice Example, Bob Example");
      expect(fetchCalls).toHaveLength(1);
      expect(fetchCalls[0]).toContain("/api/query");
      expect(readFileSync(metadataPath, "utf8")).toContain("  - Alice Example");
      expect(readFileSync(pdfPath)).toEqual(pdfBefore);
      expect(readFileSync(sourcePath)).toEqual(sourceBefore);

      rmSync(metadataPath);
      mkdirSync(metadataPath);
      fetchCalls.length = 0;
      await expect(
        fetchArxivLibraryContent({
          cacheMode: "metadata-repair",
          url: new URL("https://arxiv.org/abs/2401.12345"),
          libraryDir,
          fetchImpl,
          runCommand,
          now: new Date("2026-04-05T00:00:00Z"),
        }),
      ).rejects.toMatchObject({ code: "EISDIR" });
      expect(fetchCalls).toEqual([]);

      const emptyLibrary = (
        await Bun.$`mktemp -d /tmp/improved-webtools-arxiv-XXXXXX`.text()
      ).trim();
      try {
        fetchCalls.length = 0;
        await expect(
          fetchArxivLibraryContent({
            cacheMode: "metadata-repair",
            url: new URL("https://arxiv.org/abs/2401.12345"),
            libraryDir: emptyLibrary,
            fetchImpl,
            runCommand,
            now: new Date("2026-04-06T00:00:00Z"),
          }),
        ).rejects.toMatchObject({ code: "repair-artifacts-missing" });
        expect(fetchCalls).toEqual([]);
        expect(existsSync(join(emptyLibrary, "2401.12345", "metadata.yaml"))).toBe(false);
      } finally {
        rmSync(emptyLibrary, { recursive: true, force: true });
      }
    } finally {
      rmSync(libraryDir, { recursive: true, force: true });
    }
  });

  it("rejects corrupt arxiv cache metadata without mutating it or fetching again", async () => {
    const libraryDir = (await Bun.$`mktemp -d /tmp/improved-webtools-arxiv-XXXXXX`.text()).trim();
    const { fetchCalls, fetchImpl, runCommand } = arxivLibraryFixture();
    try {
      await fetchArxivLibraryContent({
        cacheMode: "default",
        url: new URL("https://arxiv.org/abs/2401.12345"),
        libraryDir,
        fetchImpl,
        runCommand,
        now: new Date("2026-03-10T00:00:00Z"),
      });
      const metadataPath = join(libraryDir, "2401.12345", "metadata.yaml");
      const fetchCountAfterBuild = fetchCalls.length;
      const originalMetadata = readFileSync(metadataPath, "utf8");
      const malformedMetadata = originalMetadata.replace(/^title:.*$/m, 'title: "unterminated');
      writeFileSync(metadataPath, malformedMetadata);
      await expect(
        fetchArxivLibraryContent({
          cacheMode: "default",
          url: new URL("https://arxiv.org/abs/2401.12345"),
          libraryDir,
          fetchImpl,
          runCommand,
          now: new Date("2026-03-11T00:00:00Z"),
        }),
      ).rejects.toMatchObject({ code: "malformed-yaml" });
      expect(readFileSync(metadataPath, "utf8")).toBe(malformedMetadata);
      expect(fetchCalls.length).toBe(fetchCountAfterBuild);
      const malformedList = originalMetadata.replace(/^  - "Alice Example"$/m, "  - 42");
      expect(malformedList).not.toBe(originalMetadata);
      writeFileSync(metadataPath, malformedList);
      await expect(
        fetchArxivLibraryContent({
          cacheMode: "default",
          url: new URL("https://arxiv.org/abs/2401.12345"),
          libraryDir,
          fetchImpl,
          runCommand,
          now: new Date("2026-03-11T00:00:00Z"),
        }),
      ).rejects.toMatchObject({ code: "schema-invalid" });
      expect(readFileSync(metadataPath, "utf8")).toBe(malformedList);
      expect(fetchCalls.length).toBe(fetchCountAfterBuild);

      rmSync(metadataPath);
      mkdirSync(metadataPath);
      await expect(
        fetchArxivLibraryContent({
          cacheMode: "default",
          url: new URL("https://arxiv.org/abs/2401.12345"),
          libraryDir,
          fetchImpl,
          runCommand,
          now: new Date("2026-03-11T00:00:00Z"),
        }),
      ).rejects.toMatchObject({ code: "EISDIR" });
      expect(fetchCalls.length).toBe(fetchCountAfterBuild);
      rmSync(metadataPath, { recursive: true });
      writeFileSync(metadataPath, originalMetadata);
    } finally {
      rmSync(libraryDir, { recursive: true, force: true });
    }
  });

  it("rejects unsafe tar archive entries before extraction", async () => {
    const libraryDir = (
      await Bun.$`mktemp -d /tmp/improved-webtools-arxiv-unsafe-XXXXXX`.text()
    ).trim();
    const apiXml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:arxiv="http://arxiv.org/schemas/atom" xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>http://arxiv.org/abs/2401.12345v3</id>
    <title>Unsafe Archive Fixture</title>
    <updated>2025-06-17T20:37:32Z</updated>
    <published>2024-01-22T19:00:00Z</published>
    <author><name>Alice Example</name></author>
    <summary>Unsafe archive fixture.</summary>
    <category term="eess.SP"/>
  </entry>
</feed>`;

    const fetchImpl = Object.assign(
      async (input: string | Request | URL) => {
        const url = inputUrl(input);
        if (url.includes("/api/query")) {
          return new Response(apiXml, { status: 200 });
        }
        if (url.includes("/pdf/2401.12345.pdf")) {
          return new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]), { status: 200 });
        }
        if (url.includes("/e-print/2401.12345")) {
          return new Response(new Uint8Array([0x1f, 0x8b]), { status: 200 });
        }
        return new Response("unexpected", { status: 404, statusText: "Not Found" });
      },
      { preconnect: () => {} },
    );

    const runCommand = async (args: string[]) => {
      if (args[0] === "tar" && args[1] === "-tzf") {
        return { stdoutText: "../../tmp/pwn\n", stderrText: "", exitCode: 0 };
      }
      return { stdoutText: "", stderrText: "", exitCode: 0 };
    };

    try {
      let rejectionMessage = "";
      try {
        await fetchArxivLibraryContent({
          cacheMode: "default",
          url: new URL("https://arxiv.org/abs/2401.12345"),
          libraryDir,
          fetchImpl,
          runCommand,
          now: new Date("2026-03-09T00:00:00Z"),
        });
      } catch (error) {
        if (error instanceof Error) {
          rejectionMessage = error.message;
        }
      }
      expect(rejectionMessage).toContain("unsafe arXiv source archive entry");
    } finally {
      rmSync(libraryDir, { recursive: true, force: true });
    }
  });
});
