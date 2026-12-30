import { strict as assert } from "node:assert";
import { z } from "zod";
import { type ApiHandlerInput, apiGet, DISCUSSION_FORMATS, htmlToMarkdown } from "../api.ts";
import type { WebFetchHandlerResult } from "../types.ts";

export const HACKERNEWS_DOMAINS = ["news.ycombinator.com"] as const;

function itemId(url: URL): string | undefined {
  const id = url.searchParams.get("id");
  return url.pathname === "/item" && id !== null && /^\d+$/.test(id) ? id : undefined;
}

export function isHackerNewsItem(url: URL): boolean {
  return itemId(url) !== undefined;
}

// The API sends only `id` and `children` for an item that was deleted or flagged dead.
const itemSchema = z.object({
  id: z.number(),
  type: z.string().optional(),
  author: z.string().nullish(),
  created_at: z.string().optional(),
  title: z.string().nullish(),
  url: z.string().nullish(),
  text: z.string().nullish(),
  points: z.number().nullish(),
  options: z
    .array(z.object({ text: z.string().nullish(), points: z.number().nullish() }))
    .optional(),
  get children(): z.ZodArray<typeof itemSchema> {
    return z.array(itemSchema);
  },
});
type Item = z.infer<typeof itemSchema>;

function commentHtml(item: Item): string {
  const heading = item.author
    ? `<strong>${Bun.escapeHTML(item.author)}</strong>, ${item.created_at} (item ${item.id})`
    : `[deleted] (item ${item.id})`;
  return `<li><p>${heading}</p>${item.text ?? ""}${threadHtml(item.children)}</li>`;
}

function threadHtml(items: Item[]): string {
  return items.length === 0 ? "" : `<ul>${items.map(commentHtml).join("")}</ul>`;
}

function countComments(items: Item[]): number {
  return items.reduce((total, item) => total + 1 + countComments(item.children), 0);
}

function itemHtml(item: Item): string {
  const fields: [string, string | number | null | undefined][] = [
    ["Author", item.author],
    ["Published", item.created_at],
    ["Points", item.points],
    ["Link", item.url],
  ];
  const options = item.options ?? [];
  return [
    `<h1>${item.title ?? `Hacker News ${item.type ?? "item"} ${item.id}`}</h1>`,
    "<ul>",
    ...fields.flatMap(([label, value]) =>
      value === null || value === undefined || value === ""
        ? []
        : [`<li>${label}: ${Bun.escapeHTML(String(value))}</li>`],
    ),
    "</ul>",
    item.text ?? "",
    ...(options.length === 0
      ? []
      : [
          "<h2>Poll options</h2><ul>",
          ...options.map(({ text, points }) => `<li>${text ?? ""} (${points ?? 0} points)</li>`),
          "</ul>",
        ]),
    `<h2>Comments (${countComments(item.children)})</h2>`,
    threadHtml(item.children),
  ].join("\n");
}

export async function fetchHackerNewsMarkdown(
  input: ApiHandlerInput,
): Promise<WebFetchHandlerResult> {
  const id = itemId(input.url);
  assert.ok(id !== undefined, `Not a Hacker News item page: ${input.url}`);
  const get = apiGet("Hacker News API", input);
  // One response holds the whole comment tree.
  const item = itemSchema.parse(
    await (await get(`https://hn.algolia.com/api/v1/items/${id}`)).json(),
  );
  return {
    routeName: "hackernews",
    sourceUrl: input.url.toString(),
    content: await htmlToMarkdown(itemHtml(item), input.runCommand, DISCUSSION_FORMATS),
  };
}
