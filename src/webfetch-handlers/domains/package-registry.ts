import { strict as assert } from "node:assert";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { RunCommand, WebFetchHandlerResult } from "../types.ts";

export const PACKAGE_REGISTRY_DOMAINS = [
  "npmjs.com",
  "www.npmjs.com",
  "pypi.org",
  "crates.io",
] as const;

type HttpFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

type PackageTarget = {
  registry: "npm" | "pypi" | "crates";
  name: string;
  version?: string;
};

type Field = readonly [label: string, value: string | null | undefined];

const REGISTRY_ROOTS = {
  npm: "package",
  pypi: "project",
  crates: "crates",
} as const;

function packageTarget(url: URL): PackageTarget | undefined {
  const registry =
    url.hostname === "pypi.org" ? "pypi" : url.hostname === "crates.io" ? "crates" : "npm";
  const [root, ...rest] = url.pathname
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => decodeURIComponent(segment));
  if (root !== REGISTRY_ROOTS[registry]) return undefined;
  const nameLength = registry === "npm" && rest[0]?.startsWith("@") ? 2 : 1;
  if (rest.length < nameLength) return undefined;
  const name = rest.slice(0, nameLength).join("/");
  const tail = rest.slice(nameLength);
  if (tail.length === 0) return { registry, name };
  if (registry === "npm") {
    return tail.length === 2 && tail[0] === "v" ? { registry, name, version: tail[1] } : undefined;
  }
  return tail.length === 1 ? { registry, name, version: tail[0] } : undefined;
}

export function isPackagePage(url: URL): boolean {
  return packageTarget(url) !== undefined;
}

function render(input: {
  heading: string;
  summary: string | null | undefined;
  fields: Field[];
  dependencies: string[];
  readme: string | null | undefined;
}): string {
  const fields = input.fields.flatMap(([label, value]) => (value ? [`- ${label}: ${value}`] : []));
  const dependencies = input.dependencies.map((dependency) => `- ${dependency}`);
  return [
    `# ${input.heading}`,
    "",
    ...(input.summary ? [input.summary, ""] : []),
    ...fields,
    "",
    "## Dependencies",
    "",
    ...(dependencies.length > 0 ? dependencies : ["[none declared]"]),
    "",
    "## README",
    "",
    input.readme?.trim() || "[the registry has no README]",
  ].join("\n");
}

const npmDependenciesSchema = z.record(z.string(), z.string()).optional();
const npmRepositorySchema = z
  .union([z.string(), z.object({ url: z.string() }).transform(({ url }) => url)])
  .optional()
  .catch(undefined);
const npmVersionSchema = z.object({
  description: z.string().optional(),
  license: z.string().optional().catch(undefined),
  homepage: z.string().optional().catch(undefined),
  repository: npmRepositorySchema,
  deprecated: z.union([z.string(), z.boolean()]).optional(),
  dependencies: npmDependenciesSchema,
  optionalDependencies: npmDependenciesSchema,
  peerDependencies: npmDependenciesSchema,
});
const npmPackageSchema = z.object({
  name: z.string(),
  "dist-tags": z.object({ latest: z.string() }).loose(),
  versions: z.record(z.string(), npmVersionSchema),
  time: z.object({ modified: z.string() }).catchall(z.unknown()),
  maintainers: z.array(z.object({ name: z.string() })).optional(),
  readme: z.string().optional(),
});

async function npmMarkdown(
  target: PackageTarget,
  get: (url: string) => Promise<Response>,
): Promise<string> {
  const payload = npmPackageSchema.parse(
    await (await get(`https://registry.npmjs.org/${encodeURIComponent(target.name)}`)).json(),
  );
  const latest = payload["dist-tags"].latest;
  const version = target.version ?? latest;
  const release = payload.versions[version];
  assert.ok(release !== undefined, `npm has no version ${version} of ${payload.name}`);
  const optional = release.optionalDependencies ?? {};
  // The registry repeats optional dependencies in `dependencies`.
  const required = Object.entries(release.dependencies ?? {}).filter(
    ([name]) => !(name in optional),
  );
  return render({
    heading: `${payload.name} ${version} (npm)`,
    summary: release.description,
    fields: [
      ["Latest version", latest],
      ["Published", z.string().optional().parse(payload.time[version])],
      ["Registry entry modified", payload.time.modified],
      ["Deprecated", release.deprecated ? String(release.deprecated) : undefined],
      ["License", release.license],
      ["Maintainers", payload.maintainers?.map(({ name }) => name).join(", ")],
      ["Homepage", release.homepage],
      ["Repository", release.repository],
    ],
    dependencies: [
      ...required.map(([name, range]) => `${name} ${range}`),
      ...Object.entries(optional).map(([name, range]) => `${name} ${range} (optional)`),
      ...Object.entries(release.peerDependencies ?? {}).map(
        ([name, range]) => `${name} ${range} (peer)`,
      ),
    ],
    readme: payload.readme,
  });
}

const optionalText = z.string().nullish();
const pypiProjectSchema = z.object({
  info: z.object({
    name: z.string(),
    version: z.string(),
    summary: optionalText,
    description: optionalText,
    requires_dist: z.array(z.string()).nullable(),
    requires_python: optionalText,
    license: optionalText,
    license_expression: optionalText,
    author: optionalText,
    author_email: optionalText,
    maintainer: optionalText,
    maintainer_email: optionalText,
    classifiers: z.array(z.string()),
    project_urls: z.record(z.string(), z.string()).nullish(),
    yanked: z.boolean(),
    yanked_reason: optionalText,
  }),
  urls: z.array(z.object({ upload_time_iso_8601: z.string() })),
});

async function pypiMarkdown(
  target: PackageTarget,
  get: (url: string) => Promise<Response>,
): Promise<string> {
  const path = [target.name, ...(target.version === undefined ? [] : [target.version])]
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  const { info, urls } = pypiProjectSchema.parse(
    await (await get(`https://pypi.org/pypi/${path}/json`)).json(),
  );
  const classifier = (prefix: string) =>
    info.classifiers
      .filter((entry) => entry.startsWith(prefix))
      .map((entry) => entry.slice(prefix.length))
      .join(", ");
  return render({
    heading: `${info.name} ${info.version} (PyPI)`,
    summary: info.summary,
    fields: [
      ["Published", urls[0]?.upload_time_iso_8601],
      ["Yanked", info.yanked ? info.yanked_reason || "yes" : undefined],
      ["Development status", classifier("Development Status :: ")],
      ["Python", info.requires_python],
      ["License", info.license_expression || info.license || classifier("License :: ")],
      ["Maintainers", info.maintainer || info.maintainer_email || info.author || info.author_email],
      ...Object.entries(info.project_urls ?? {}),
    ],
    dependencies: info.requires_dist ?? [],
    readme: info.description,
  });
}

const cratesCrateSchema = z.object({
  crate: z.object({
    name: z.string(),
    description: optionalText,
    updated_at: z.string(),
    default_version: z.string(),
    homepage: optionalText,
    documentation: optionalText,
    repository: optionalText,
  }),
  versions: z.array(
    z.object({
      num: z.string(),
      created_at: z.string(),
      yanked: z.boolean(),
      yank_message: optionalText,
      license: optionalText,
      rust_version: optionalText,
    }),
  ),
});
const cratesDependenciesSchema = z.object({
  dependencies: z.array(
    z.object({
      crate_id: z.string(),
      req: z.string(),
      optional: z.boolean(),
      kind: z.enum(["normal", "build", "dev"]),
      target: z.string().nullable(),
    }),
  ),
});

async function htmlToMarkdown(html: string, runCommand: RunCommand): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "webfetch-readme-"));
  try {
    const path = join(directory, "readme.html");
    // Without these attributes pandoc writes Markdown links instead of raw HTML.
    const plain = html
      .replaceAll(' rel="nofollow noopener noreferrer"', "")
      .replaceAll(/<a href="#[^"]*" id="user-content-[^"]*"><\/a>/g, "");
    await writeFile(path, plain);
    const converted = await runCommand(["pandoc", path, "--from=html", "--to=gfm", "--wrap=none"]);
    if (converted.exitCode !== 0) {
      throw new Error(`README conversion failed: ${converted.stderrText.trim()}`);
    }
    return converted.stdoutText;
  } finally {
    await rm(directory, { recursive: true });
  }
}

async function cratesMarkdown(
  target: PackageTarget,
  get: (url: string, absent?: 404) => Promise<Response>,
  runCommand: RunCommand,
): Promise<string> {
  const root = `https://crates.io/api/v1/crates/${encodeURIComponent(target.name)}`;
  const { crate, versions } = cratesCrateSchema.parse(await (await get(root)).json());
  const version = target.version ?? crate.default_version;
  const release = versions.find(({ num }) => num === version);
  assert.ok(release !== undefined, `crates.io has no version ${version} of ${crate.name}`);
  const [dependencyResponse, readmeResponse] = await Promise.all([
    get(`${root}/${encodeURIComponent(version)}/dependencies`),
    // crates.io answers 404 for a version that was published without a README.
    get(`${root}/${encodeURIComponent(version)}/readme`, 404),
  ]);
  const { dependencies } = cratesDependenciesSchema.parse(await dependencyResponse.json());
  return render({
    heading: `${crate.name} ${version} (crates.io)`,
    summary: crate.description,
    fields: [
      ["Default version", crate.default_version],
      ["Published", release.created_at],
      ["Crate updated", crate.updated_at],
      ["Yanked", release.yanked ? release.yank_message || "yes" : undefined],
      ["License", release.license],
      ["Rust version", release.rust_version],
      ["Homepage", crate.homepage],
      ["Documentation", crate.documentation],
      ["Repository", crate.repository],
    ],
    dependencies: dependencies.map(({ crate_id, req, kind, optional, target: platform }) => {
      const notes = [
        ...(kind === "normal" ? [] : [kind]),
        ...(optional ? ["optional"] : []),
        ...(platform === null ? [] : [platform]),
      ];
      return `${crate_id} ${req}${notes.length > 0 ? ` (${notes.join(", ")})` : ""}`;
    }),
    readme: readmeResponse.ok
      ? await htmlToMarkdown(await readmeResponse.text(), runCommand)
      : undefined,
  });
}

export async function fetchPackageMarkdown(input: {
  url: URL;
  fetchImpl: HttpFetch;
  runCommand: RunCommand;
  userAgent: string;
}): Promise<WebFetchHandlerResult> {
  const target = packageTarget(input.url);
  assert.ok(target !== undefined, `Not a package page: ${input.url}`);
  const get = async (url: string, absent?: 404): Promise<Response> => {
    const response = await input.fetchImpl(url, {
      headers: { "User-Agent": input.userAgent },
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok && response.status !== absent) {
      throw new Error(
        `package registry request failed for ${url} with HTTP ${response.status}: ${(await response.text()).trim()}`,
      );
    }
    return response;
  };
  const markdown = {
    npm: () => npmMarkdown(target, get),
    pypi: () => pypiMarkdown(target, get),
    crates: () => cratesMarkdown(target, get, input.runCommand),
  };
  return {
    routeName: target.registry,
    sourceUrl: input.url.toString(),
    content: await markdown[target.registry](),
  };
}
