import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import type { ApiHandlerInput } from "@webfetch-handlers/api.ts";
import {
  fetchHackerNewsMarkdown,
  isHackerNewsItem,
} from "@webfetch-handlers/domains/hackernews.ts";
import {
  fetchHuggingFaceMarkdown,
  isHuggingFaceCard,
} from "@webfetch-handlers/domains/huggingface.ts";
import {
  fetchStackExchangeMarkdown,
  isStackExchangeQuestion,
} from "@webfetch-handlers/domains/stackexchange.ts";

// A local server that answers with fixed data in the shape the services publish:
// - Hacker News: app/serializers/item_serializer.rb in github.com/algolia/hn-search
// - Stack Exchange: api.stackexchange.com/docs (wrapper, paging, answers-on-questions)
// - Hugging Face: ModelInfo, DatasetInfo and the resolve URL in the huggingface_hub package
const comment = (id: number, author: string, text: string, children: object[] = []) => ({
  id,
  created_at: "2026-01-02T03:04:05.000Z",
  created_at_i: 1767323045,
  type: "comment",
  author,
  text: `<p>${text}</p>`,
  points: null,
  parent_id: 1,
  story_id: 1,
  children,
});

const hackerNewsItems: Record<string, object> = {
  "1": {
    id: 1,
    created_at: "2026-01-02T00:00:00.000Z",
    created_at_i: 1767312000,
    type: "story",
    author: "poster",
    title: "Sets &amp; maps",
    url: "https://example.org/a_b?x=1&y=2",
    text: null,
    points: 42,
    children: [
      comment(
        2,
        "alice",
        'See <a href="https:&#x2F;&#x2F;example.org&#x2F;ref" rel="nofollow">the reference</a><pre><code>if a &lt; b:\n    stop()</code></pre>',
        [comment(3, "bob", "A nested reply")],
      ),
      { id: 4, children: [comment(5, "carol", "A reply to a deleted comment")] },
    ],
  },
  "6": {
    id: 6,
    created_at: "2026-01-02T00:00:00.000Z",
    created_at_i: 1767312000,
    type: "poll",
    author: "poster",
    title: "Which one?",
    text: "",
    points: 3,
    children: [],
    options: [{ id: 7, type: "pollopt", text: "<p>The first</p>", points: 9 }],
  },
};

const ANSWER_COUNT = 101;
const answers = Array.from({ length: ANSWER_COUNT }, (_, index) => ({
  answer_id: 1000 + index,
  question_id: 77,
  is_accepted: index === 1,
  score: ANSWER_COUNT - index,
  creation_date: 1767312000,
  last_activity_date: 1767312000,
  content_license: "CC BY-SA 4.0",
  owner:
    index === 0
      ? { user_type: "does_not_exist", display_name: "user1" }
      : { user_type: "registered", display_name: "A &amp; B", user_id: index },
  body:
    index === 0
      ? '<p>By $\\sum_i a_i = b_1$ and</p>\n\n<pre class="lang-py prettyprint-override"><code>x = a &lt; b\n</code></pre>'
      : `<p>Body of answer number ${index}.</p>`,
}));

function stackExchange(url: URL): Response {
  const wrapper = { quota_max: 300, quota_remaining: 299 };
  if (url.searchParams.get("site") !== "math.stackexchange.com") {
    return Response.json(
      { error_id: 400, error_message: "No site found for name", error_name: "bad_parameter" },
      { status: 400 },
    );
  }
  expect(url.searchParams.get("filter")).toBe("withbody");
  if (url.pathname === "/2.3/questions/77") {
    return Response.json({
      ...wrapper,
      has_more: false,
      items: [
        {
          question_id: 77,
          title: "Is $a_1$ &lt; $b_1$?",
          body: "<p>A question with <code>code_here</code>.</p>",
          score: 5,
          creation_date: 1767312000,
          tags: ["sequences", "inequality"],
          is_answered: true,
          accepted_answer_id: 1001,
          answer_count: ANSWER_COUNT,
          owner: { user_type: "registered", display_name: "Asker", user_id: 9 },
          link: "https://math.stackexchange.com/questions/77/title",
        },
      ],
    });
  }
  if (url.pathname === "/2.3/questions/77/answers") {
    const page = Number(url.searchParams.get("page"));
    const size = Number(url.searchParams.get("pagesize"));
    const items = answers.slice((page - 1) * size, page * size);
    return Response.json({ ...wrapper, items, has_more: page * size < answers.length });
  }
  return Response.json({ ...wrapper, items: [], has_more: false });
}

function huggingFace(url: URL): Response {
  const responses: Record<string, () => Response> = {
    "/api/models/acme/small-model": () =>
      Response.json({
        _id: "0",
        id: "acme/small-model",
        author: "acme",
        gated: "manual",
        lastModified: "2026-01-02T00:00:00.000Z",
        likes: 7,
        downloads: 1234,
        tags: ["transformers", "license:other"],
        pipeline_tag: "text-generation",
        library_name: "transformers",
        cardData: {
          license: "other",
          license_name: "acme-license",
          base_model: ["acme/base-a", "acme/base-b"],
        },
      }),
    "/acme/small-model/resolve/main/README.md": () =>
      new Response("---\nlicense: other\n---\n# Small model\n\n`a &lt; b` stays as written.\n"),
    "/api/datasets/acme/rows": () =>
      Response.json({
        _id: "1",
        id: "acme/rows",
        gated: false,
        downloads: 3,
        likes: 0,
        tags: [],
        cardData: { license: ["mit", "cc-by-4.0"] },
      }),
    "/api/models/acme/broken": () => Response.json({ id: "acme/broken" }),
    "/acme/broken/resolve/main/README.md": () =>
      new Response("Service unavailable", { status: 503 }),
  };
  return (
    responses[url.pathname]?.() ??
    Response.json({ error: "Repository not found" }, { status: 404 })
  );
}

describe("handlers that read a published API", () => {
  let server: ReturnType<typeof Bun.serve>;
  const requests: string[] = [];

  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(request) {
        const local = new URL(request.url);
        const [, host, ...path] = local.pathname.split("/");
        const url = new URL(`https://${host}/${path.join("/")}${local.search}`);
        requests.push(url.href);
        if (host === "hn.algolia.com") {
          const item = hackerNewsItems[url.pathname.replace("/api/v1/items/", "")];
          return item === undefined
            ? Response.json({ status: 404, error: "Not Found" }, { status: 404 })
            : Response.json(item);
        }
        return host === "api.stackexchange.com" ? stackExchange(url) : huggingFace(url);
      },
    });
  });
  afterAll(async () => {
    await server.stop(true);
  });

  const input = (url: string): ApiHandlerInput => ({
    url: new URL(url),
    fetchImpl: async (target, init) => {
      const url = new URL(target instanceof Request ? target.url : target);
      return fetch(new URL(`/${url.host}${url.pathname}${url.search}`, server.url), init);
    },
    runCommand: async (args) => {
      const child = Bun.spawn(args, { stdout: "pipe", stderr: "pipe" });
      const [stdoutText, stderrText, exitCode] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      return { stdoutText, stderrText, exitCode };
    },
    userAgent: "test-agent/1.0",
  });

  it("selects each handler only for the pages it can read", () => {
    const cases: [(url: URL) => boolean, string[], string[]][] = [
      [
        isHackerNewsItem,
        ["https://news.ycombinator.com/item?id=1"],
        ["https://news.ycombinator.com/news", "https://news.ycombinator.com/user?id=pg"],
      ],
      [
        isStackExchangeQuestion,
        [
          "https://stackoverflow.com/questions/11227809/why-is-it-faster",
          "https://math.stackexchange.com/q/77",
          "https://math.meta.stackexchange.com/questions/77",
        ],
        [
          "https://stackoverflow.com/questions/tagged/python",
          "https://stackexchange.com/questions/77",
          "https://stackoverflow.com/users/77/name",
        ],
      ],
      [
        isHuggingFaceCard,
        ["https://huggingface.co/acme/small-model", "https://huggingface.co/datasets/acme/rows"],
        [
          "https://huggingface.co/docs/hub",
          "https://huggingface.co/papers/2401.12345",
          "https://huggingface.co/spaces/acme/demo",
          "https://huggingface.co/acme/small-model/tree/main",
          "https://discuss.huggingface.co/t/topic",
        ],
      ],
    ];
    for (const [supports, accepted, rejected] of cases) {
      expect(accepted.filter((url) => !supports(new URL(url)))).toEqual([]);
      expect(rejected.filter((url) => supports(new URL(url)))).toEqual([]);
    }
  });

  it("renders a Hacker News item with its whole comment tree", async () => {
    const { content, routeName } = await fetchHackerNewsMarkdown(
      input("https://news.ycombinator.com/item?id=1"),
    );
    expect(routeName).toBe("hackernews");
    expect(content).toContain("# Sets & maps\n");
    expect(content).toContain("- Points: 42");
    expect(content).toContain("## Comments (4)");
    expect(content).toContain("[the reference](https://example.org/ref)");
    expect(content).toContain("if a < b:\n");
    expect(content).toMatch(/^- \*\*alice\*\*/m);
    expect(content).toMatch(/^ {2}- \*\*bob\*\*/m);
    expect(content).toMatch(/^- \\\[deleted\\\] \(item 4\)\n\n {2}- \*\*carol\*\*/m);

    const poll = await fetchHackerNewsMarkdown(input("https://news.ycombinator.com/item?id=6"));
    expect(poll.content).toContain("The first");
    expect(poll.content).toContain("(9 points)");

    await expect(
      fetchHackerNewsMarkdown(input("https://news.ycombinator.com/item?id=8")),
    ).rejects.toThrow("HTTP 404");
  });

  it("renders a Stack Exchange question with every answer from every page", async () => {
    requests.length = 0;
    const { content, routeName } = await fetchStackExchangeMarkdown(
      input("https://math.stackexchange.com/questions/77/title"),
    );
    expect(routeName).toBe("stackexchange");
    expect(content).toContain("# Is $a_1$ \\< $b_1$?");
    expect(content).toContain("`code_here`");
    expect(content).toContain("$\\sum_i a_i = b_1$");
    expect(content).toContain("x = a < b");
    expect(content).toContain("### Answer 1001, score 100, accepted");
    expect(content).toContain("A & B, 2026-01-02T00:00:00.000Z");
    expect(content.match(/^### Answer /gm)).toHaveLength(ANSWER_COUNT);
    expect(content).toContain("Body of answer number 100.");
    expect(requests.filter((url) => url.includes("/answers"))).toHaveLength(2);

    await expect(
      fetchStackExchangeMarkdown(input("https://math.stackexchange.com/questions/78")),
    ).rejects.toThrow("no question 78 on math.stackexchange.com");
    await expect(
      fetchStackExchangeMarkdown(input("https://absent.stackexchange.com/questions/77")),
    ).rejects.toThrow("No site found for name");
  });

  it("renders Hugging Face model and dataset cards", async () => {
    const model = await fetchHuggingFaceMarkdown(input("https://huggingface.co/acme/small-model"));
    expect(model.routeName).toBe("huggingface");
    expect(model.content).toContain("# acme/small-model (Hugging Face model)");
    expect(model.content).toContain("- License name: acme-license");
    expect(model.content).toContain("- Base model: acme/base-a, acme/base-b");
    expect(model.content).toContain("- Access: gated (manual)");
    expect(model.content).toContain("`a &lt; b` stays as written.");

    const dataset = await fetchHuggingFaceMarkdown(
      input("https://huggingface.co/datasets/acme/rows"),
    );
    expect(dataset.content).toContain("# acme/rows (Hugging Face dataset)");
    expect(dataset.content).toContain("- License: mit, cc-by-4.0");
    expect(dataset.content).toContain("[the repository has no README]");
    expect(dataset.content).not.toContain("Access:");

    await expect(
      fetchHuggingFaceMarkdown(input("https://huggingface.co/acme/broken")),
    ).rejects.toThrow("HTTP 503: Service unavailable");
    await expect(
      fetchHuggingFaceMarkdown(input("https://huggingface.co/acme/absent")),
    ).rejects.toThrow("HTTP 404");
  });
});
