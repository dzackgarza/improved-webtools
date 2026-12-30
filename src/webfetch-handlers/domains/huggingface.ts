import { strict as assert } from "node:assert";
import { z } from "zod";
import { type ApiHandlerInput, apiGet } from "../api.ts";
import type { WebFetchHandlerResult } from "../types.ts";

export const HUGGINGFACE_DOMAINS = ["huggingface.co", "hf.co"] as const;

type Repository = { kind: "model" | "dataset"; id: string };

// First path segments that belong to the site itself, not to a model's owner.
const SITE_SECTIONS: ReadonlySet<string> = new Set([
  "api",
  "blog",
  "buckets",
  "chat",
  "collections",
  "datasets",
  "docs",
  "kernels",
  "learn",
  "models",
  "organizations",
  "papers",
  "posts",
  "settings",
  "spaces",
  "tasks",
]);

function repository(url: URL): Repository | undefined {
  // Subdomains such as discuss.huggingface.co are other services.
  if (!HUGGINGFACE_DOMAINS.some((domain) => domain === url.hostname)) return undefined;
  const segments = url.pathname.split("/").filter((segment) => segment.length > 0);
  const isDataset = segments[0] === "datasets";
  const name = isDataset ? segments.slice(1) : segments;
  if (name.length !== 2 || SITE_SECTIONS.has(name[0] as string)) return undefined;
  return { kind: isDataset ? "dataset" : "model", id: name.join("/") };
}

export function isHuggingFaceCard(url: URL): boolean {
  return repository(url) !== undefined;
}

const textList = z
  .union([z.string().transform((value) => [value]), z.array(z.string())])
  .nullish()
  .catch(undefined);
// The card is metadata that the author wrote; the Hub does not enforce its types.
const cardSchema = z.object({
  license: textList,
  license_name: textList,
  license_link: textList,
  base_model: textList,
});
const repositorySchema = z.object({
  id: z.string(),
  downloads: z.number().optional(),
  likes: z.number().optional(),
  lastModified: z.string().optional(),
  gated: z.union([z.string(), z.boolean()]).optional(),
  library_name: z.string().optional(),
  pipeline_tag: z.string().optional(),
  tags: z.array(z.string()).optional(),
  cardData: cardSchema.nullish(),
});

export async function fetchHuggingFaceMarkdown(
  input: Omit<ApiHandlerInput, "runCommand">,
): Promise<WebFetchHandlerResult> {
  const target = repository(input.url);
  assert.ok(target !== undefined, `Not a Hugging Face model or dataset page: ${input.url}`);
  const get = apiGet("Hugging Face", input);
  const page = `https://huggingface.co/${target.kind === "dataset" ? "datasets/" : ""}${target.id}`;
  const [information, readme] = await Promise.all([
    get(`https://huggingface.co/api/${target.kind}s/${target.id}`),
    // 404 means that the repository has no README.
    get(`${page}/resolve/main/README.md`, 404),
  ]);
  const payload = repositorySchema.parse(await information.json());
  const card = payload.cardData;
  const fields: [string, string | number | undefined][] = [
    ["License", card?.license?.join(", ")],
    ["License name", card?.license_name?.join(", ")],
    ["License link", card?.license_link?.join(", ")],
    ["Base model", card?.base_model?.join(", ")],
    ["Task", payload.pipeline_tag],
    ["Library", payload.library_name],
    ["Downloads in the last 30 days", payload.downloads],
    ["Likes", payload.likes],
    ["Last modified", payload.lastModified],
    ["Access", payload.gated ? `gated (${payload.gated})` : undefined],
    ["Tags", payload.tags?.join(", ")],
  ];
  return {
    routeName: "huggingface",
    sourceUrl: input.url.toString(),
    content: [
      `# ${payload.id} (Hugging Face ${target.kind})`,
      "",
      ...fields.flatMap(([label, value]) =>
        value === undefined || value === "" ? [] : [`- ${label}: ${value}`],
      ),
      "",
      "## README",
      "",
      readme.ok ? (await readme.text()).trim() : "[the repository has no README]",
    ].join("\n"),
  };
}
