import { strict as assert } from "node:assert";
import { z } from "zod";
import {
  type ApiGet,
  type ApiHandlerInput,
  apiGet,
  DISCUSSION_FORMATS,
  htmlToMarkdown,
} from "../api.ts";
import type { WebFetchHandlerResult } from "../types.ts";

export const STACKEXCHANGE_DOMAINS = [
  "stackexchange.com",
  "stackoverflow.com",
  "serverfault.com",
  "superuser.com",
  "askubuntu.com",
  "stackapps.com",
  "mathoverflow.net",
] as const;

function questionId(url: URL): string | undefined {
  return url.pathname.match(/^\/(?:questions|q)\/(\d+)(?:\/|$)/)?.[1];
}

export function isStackExchangeQuestion(url: URL): boolean {
  return url.hostname !== "stackexchange.com" && questionId(url) !== undefined;
}

// Titles and names arrive as HTML text, so they go into the page without escaping.
const ownerSchema = z.object({ display_name: z.string().optional() }).optional();
const questionSchema = z.object({
  title: z.string(),
  body: z.string(),
  score: z.number(),
  creation_date: z.number(),
  tags: z.array(z.string()),
  owner: ownerSchema,
  closed_reason: z.string().optional(),
});
const answerSchema = z.object({
  answer_id: z.number(),
  body: z.string(),
  score: z.number(),
  creation_date: z.number(),
  is_accepted: z.boolean(),
  owner: ownerSchema,
});
type Answer = z.infer<typeof answerSchema>;

function pageSchema<Schema extends z.ZodType>(item: Schema) {
  return z.object({
    items: z.array(item),
    has_more: z.boolean(),
    backoff: z.number().optional(),
  });
}

function questionUrl(id: string, site: string, method: "" | "/answers"): URL {
  const url = new URL(`https://api.stackexchange.com/2.3/questions/${id}${method}`);
  url.searchParams.set("site", site);
  url.searchParams.set("filter", "withbody");
  return url;
}

async function allAnswers(id: string, site: string, get: ApiGet): Promise<Answer[]> {
  const answers: Answer[] = [];
  for (let page = 1; ; page += 1) {
    const url = questionUrl(id, site, "/answers");
    url.searchParams.set("order", "desc");
    url.searchParams.set("sort", "votes");
    url.searchParams.set("pagesize", "100");
    url.searchParams.set("page", String(page));
    const result = pageSchema(answerSchema).parse(await (await get(url)).json());
    answers.push(...result.items);
    if (!result.has_more) return answers;
    // The API requires this wait before the same method is called again.
    await Bun.sleep((result.backoff ?? 0) * 1000);
  }
}

function isoTime(seconds: number): string {
  return new Date(seconds * 1000).toISOString();
}

function byline(post: { owner?: z.infer<typeof ownerSchema>; creation_date: number }): string {
  return `${post.owner?.display_name ?? "[deleted user]"}, ${isoTime(post.creation_date)}`;
}

export async function fetchStackExchangeMarkdown(
  input: ApiHandlerInput,
): Promise<WebFetchHandlerResult> {
  const id = questionId(input.url);
  assert.ok(id !== undefined, `Not a Stack Exchange question page: ${input.url}`);
  const site = input.url.hostname.replace(/^www\./, "");
  const get = apiGet("Stack Exchange API", input);
  const [questions, answers] = await Promise.all([
    get(questionUrl(id, site, "")).then(async (response) =>
      pageSchema(questionSchema).parse(await response.json()),
    ),
    allAnswers(id, site, get),
  ]);
  const question = questions.items[0];
  assert.ok(question !== undefined, `Stack Exchange has no question ${id} on ${site}`);
  const html = [
    `<h1>${question.title}</h1>`,
    "<ul>",
    `<li>Asked by: ${byline(question)}</li>`,
    `<li>Score: ${question.score}</li>`,
    `<li>Tags: ${question.tags.join(", ")}</li>`,
    ...(question.closed_reason ? [`<li>Closed: ${question.closed_reason}</li>`] : []),
    "<li>Comments: not included</li>",
    "</ul>",
    "<h2>Question</h2>",
    question.body,
    `<h2>Answers (${answers.length})</h2>`,
    ...answers.map(
      (answer) =>
        `<h3>Answer ${answer.answer_id}, score ${answer.score}${answer.is_accepted ? ", accepted" : ""}</h3><p>${byline(answer)}</p>${answer.body}`,
    ),
  ].join("\n");
  return {
    routeName: "stackexchange",
    sourceUrl: input.url.toString(),
    content: await htmlToMarkdown(html, input.runCommand, DISCUSSION_FORMATS),
  };
}
