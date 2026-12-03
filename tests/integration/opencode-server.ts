import { afterAll, beforeAll } from "bun:test";
import { spawn } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { ToolContext } from "@opencode-ai/plugin";
import { createOpencodeClient } from "@opencode-ai/sdk";
import getPort from "get-port";
import { z } from "zod";
import { ImprovedWebSearchPlugin } from "../../src/index";

const TOOL_DIR = process.cwd();
const pluginUrl = pathToFileURL(join(TOOL_DIR, "src/index.ts")).href;
const TEST_PROVIDER = "opencode";
const TEST_MODEL = "deepseek-v4-flash-free";

const listedToolSchema = z.object({
  id: z.string(),
  description: z.string(),
});
const toolListSchema = z.array(listedToolSchema);

type ListedTool = z.infer<typeof listedToolSchema>;

async function provisionConfig(root: string) {
  const config = join(root, "config", "opencode");
  await mkdir(config, { recursive: true });
  for (const name of ["package.json", "bun.lock", "package-lock.json"]) {
    await copyFile(join(TOOL_DIR, "tests/fixtures/opencode-config", name), join(config, name));
  }
  const install = Bun.spawn(["bun", "install", "--frozen-lockfile", "--ignore-scripts"], {
    cwd: config,
    stdout: "inherit",
    stderr: "inherit",
    signal: AbortSignal.timeout(60_000),
  });
  const status = await install.exited;
  if (status !== 0) {
    throw new Error(`OpenCode config dependency installation exited ${status}.`);
  }
}

async function startServer(root: string) {
  const port = await getPort();
  const url = `http://127.0.0.1:${port}`;
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith("OPENCODE_")),
  );
  const child = spawn(
    join(TOOL_DIR, "node_modules/.bin/opencode"),
    ["serve", "--hostname=127.0.0.1", `--port=${port}`],
    {
      cwd: TOOL_DIR,
      env: {
        ...env,
        HOME: root,
        XDG_CONFIG_HOME: join(root, "config"),
        XDG_DATA_HOME: join(root, "data"),
        XDG_CACHE_HOME: join(root, "cache"),
        XDG_STATE_HOME: join(root, "state"),
        OPENCODE_DISABLE_DEFAULT_PLUGINS: "true",
        OPENCODE_DISABLE_AUTOUPDATE: "true",
        OPENCODE_DISABLE_MODELS_FETCH: "true",
        OPENCODE_DISABLE_PROJECT_CONFIG: "true",
        OPENCODE_CONFIG_CONTENT: JSON.stringify({
          model: `${TEST_PROVIDER}/${TEST_MODEL}`,
          plugin: [pluginUrl],
          permission: { webfetch: "allow" },
        }),
      },
    },
  );
  const exited = new Promise<void>((resolve) => child.once("close", () => resolve()));
  const close = async () => {
    child.kill("SIGKILL");
    await exited;
  };
  try {
    await new Promise<void>((resolve, reject) => {
      let output = "";
      const timer = setTimeout(
        () => reject(new Error(`OpenCode startup timed out:\n${output}`)),
        30_000,
      );
      child.stdout.on("data", (chunk) => {
        output += chunk.toString();
        if (output.includes(`opencode server listening on ${url}`)) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.stderr.on("data", (chunk) => {
        output += chunk.toString();
      });
      child.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once("exit", (status) => {
        clearTimeout(timer);
        reject(new Error(`OpenCode exited ${status}:\n${output}`));
      });
    });
    return { url, close };
  } catch (error) {
    await close();
    throw error;
  }
}

async function listTools(root: string): Promise<ListedTool[]> {
  const server = await startServer(root);
  try {
    const url = new URL("/experimental/tool", server.url);
    url.searchParams.set("provider", TEST_PROVIDER);
    url.searchParams.set("model", TEST_MODEL);
    const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (!response.ok) {
      throw new Error(`OpenCode tool registry request failed with HTTP ${response.status}.`);
    }
    return toolListSchema.parse(await response.json());
  } finally {
    await server.close();
  }
}

export function resolvedTool(tools: ListedTool[], id: string): ListedTool {
  const registeredTool = tools.findLast((candidate) => candidate.id === id);
  if (registeredTool === undefined) {
    throw new Error(`OpenCode did not register ${id}.`);
  }
  return registeredTool;
}

function integrationToolContext(): ToolContext {
  return {
    sessionID: "ses_improved_webtools_integration",
    messageID: "msg_improved_webtools_integration",
    agent: "build",
    directory: TOOL_DIR,
    worktree: TOOL_DIR,
    abort: new AbortController().signal,
    metadata() {},
    async ask() {},
  };
}

async function executePluginWebFetch(root: string, url: string): Promise<string> {
  const server = await startServer(root);
  try {
    const client = createOpencodeClient({ baseUrl: server.url });
    const plugin = await ImprovedWebSearchPlugin({
      client,
      project: {
        id: "improved-webtools-integration",
        worktree: TOOL_DIR,
        time: { created: 0 },
      },
      directory: TOOL_DIR,
      worktree: TOOL_DIR,
      serverUrl: new URL(server.url),
      $: Bun.$,
    });
    const webFetch = plugin.tool?.webfetch;
    if (webFetch === undefined) {
      throw new Error("The plugin did not export webfetch.");
    }
    return await webFetch.execute({ url, overwrite_cache: true }, integrationToolContext());
  } finally {
    await server.close();
  }
}

export function openCodeFixture() {
  let root: string;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "improved-webtools-opencode-"));
    try {
      await provisionConfig(root);
    } catch (error) {
      await rm(root, { recursive: true, force: true });
      throw error;
    }
  }, 90_000);
  afterAll(async () => {
    if (root !== undefined) {
      await rm(root, { recursive: true, force: true });
    }
  });
  return {
    listTools: () => listTools(root),
    executePluginWebFetch: (url: string) => executePluginWebFetch(root, url),
  };
}
