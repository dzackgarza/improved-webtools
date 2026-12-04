import { describe, expect, it } from "bun:test";
import { openCodeFixture, resolvedTool } from "./opencode-server";

const { executePluginWebFetch, listTools } = openCodeFixture();

describe("improved-webtools live integration", () => {
  it("resolves the normal file plugin over the built-in web tools", async () => {
    const tools = await listTools();

    expect(resolvedTool(tools, "webfetch").description).toBe(
      "Use when you need to read a webpage URL as plain text content. Returns the complete page, never a truncated slice: a page over the inline limit is saved to a file and the response gives its path. Read what the task needs from that file, and state only what you read.",
    );
    expect(resolvedTool(tools, "websearch").description).toContain(
      "Optional categories for narrowing only",
    );
  }, 30_000);

  it.each([
    "https://www.reddit.com/r/OpenAI/comments/1hn44qh/anyone_else_excited_for_o3_mini_release/",
    "https://www.reddit.com/comments/1hn44qh",
    "https://redd.it/1hn44qh",
  ])(
    "fetches the exact Reddit permalink through the plugin webfetch tool: %s",
    async (url) => {
      const output = await executePluginWebFetch(url);

      expect(output).toContain("[improved-webtools diagnostic] ID: improved-webtools/webfetch");
      expect(output).toContain("Route: reddit");
      expect(output).toContain("- Permalink: https://www.reddit.com/r/OpenAI/comments/1hn44qh/");
      expect(output).toContain("- Author: u/Thinklikeachef");
      expect(output).toMatch(/^- Comments extracted: [1-9][0-9]*$/m);
      expect(output).toMatch(/^  - u\/[^\n]+ \(score -?[0-9]+\):$/m);
      expect(output).not.toContain("[no comments]");
    },
    200_000,
  );
});
