import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { SaxesParser, type SaxesTagNS } from "saxes";
import { parseDocument, stringify, type Document } from "yaml";
import { z } from "zod";

import {
  type CommandExecutionResult,
  hostMatchesDomain,
  type RunCommand,
  type WebFetchCacheMode,
  type WebFetchHandlerResult,
} from "../types.ts";

export const ARXIV_DOMAINS = ["arxiv.org", "www.arxiv.org"] as const;

const ARXIV_ID_PATTERN = /^(?:[a-z.-]+\/\d{7}|\d{4}\.\d{4,5})$/i;
const ATOM_NAMESPACE = "http://www.w3.org/2005/Atom";
const ARXIV_NAMESPACE = "http://arxiv.org/schemas/atom";
const CURRENT_PARSER_PROVENANCE = "saxes-yaml-v1";

const ARXIV_RATE_EXCEEDED = [
  "arXiv API case: `429 Rate exceeded`.",
  "Interpretation: this indicates arXiv server capacity pressure, not abusive request rate from your script.",
  "Action: retry later with backoff; keep polite spacing (~3 seconds) between repeated API calls.",
  "Reference: https://groups.google.com/a/arxiv.org/g/api/c/pNB3lnxf4mQ",
].join("\n");
const ARXIV_EXCESSIVE_USE = [
  "arXiv API case: `503 Service Unavailable`.",
  "Interpretation: this is the excessive-use signal from arXiv API ops.",
  "Action: reduce request frequency, use smaller slices/paging, and keep polite spacing (~3 seconds) between repeated calls.",
  "Reference: https://groups.google.com/a/arxiv.org/g/api/c/pNB3lnxf4mQ",
].join("\n");

export function formatArxivServiceMessage(input: {
  url: URL;
  statusCode?: number;
  content: string;
}): string | undefined {
  if (!hostMatchesDomain(input.url.hostname, "arxiv.org")) {
    return undefined;
  }
  const body = input.content.trim().toLowerCase();
  if (input.statusCode === 429 || body === "rate exceeded." || body === "rate exceeded") {
    return ARXIV_RATE_EXCEEDED;
  }
  if (input.statusCode === 503) {
    return ARXIV_EXCESSIVE_USE;
  }
  return undefined;
}

function firstArxivQueryId(url: URL): string | undefined {
  const ids = url.searchParams.get("id_list");
  if (ids === null) {
    return undefined;
  }
  const first = ids
    .split(",")
    .map((item) => item.trim())
    .find((item) => item.length > 0);
  return first?.replace(/^arxiv:/i, "");
}

export function buildArxivFallbackUrl(url: URL): URL | undefined {
  if (!hostMatchesDomain(url.hostname, "arxiv.org") || url.pathname !== "/api/query") {
    return undefined;
  }
  const id = firstArxivQueryId(url);
  if (id !== undefined) {
    const page = new URL("https://arxiv.org/");
    page.pathname = `/abs/${id}`;
    return page;
  }
  const query = url.searchParams.get("search_query");
  if (query === null || query.trim().length === 0) {
    return undefined;
  }
  const page = new URL("https://arxiv.org/search/");
  page.searchParams.set("query", query.trim());
  page.searchParams.set("searchtype", "all");
  page.searchParams.set("source", "header");
  return page;
}

export function isLikelyArxivErrorBody(content: string): boolean {
  const normalized = content.trim().toLowerCase();
  return (
    normalized === "rate exceeded." ||
    normalized === "rate exceeded" ||
    normalized === "service unavailable." ||
    normalized === "service unavailable" ||
    normalized.includes("service temporarily unavailable") ||
    normalized.includes("too many requests")
  );
}

type ArxivMetadata = {
  arxivId: string;
  title: string;
  authors: string[];
  abstractText: string;
  categories: string[];
  primaryCategory: string;
  publishedDate: string;
  updatedDate: string;
  doi: string;
  journalRef: string;
  abstractUrl: string;
  pdfUrl: string;
  sourceUrl: string;
};

type ArxivLibraryArtifacts = {
  paperDir: string;
  metadataPath: string;
  summaryPath: string;
  bibtexPath: string;
  pdfPath: string;
  sourceArchivePath: string;
  sourceDir: string;
  markdownPath: string;
  htmlPath: string;
};

type ArxivCacheMode = WebFetchCacheMode | "metadata-repair";

type FetchImpl = typeof fetch;

type FetchArxivLibraryContentInput = {
  url: URL;
  libraryDir?: string;
  fetchImpl?: FetchImpl;
  runCommand?: RunCommand;
  now?: Date;
  cacheMode: ArxivCacheMode;
};

type ArxivLibraryStatus = "built" | "hit" | "refreshed" | "repaired";

const arxivPersistedRecordSchema = z
  .object({
    arxiv_id: z.string(),
    title: z.string(),
    authors: z.array(z.string()),
    abstract: z.string(),
    categories: z.array(z.string()),
    primary_category: z.string(),
    published_date: z.string(),
    updated_date: z.string(),
    doi: z.string(),
    journal_ref: z.string(),
    abstract_url: z.string(),
    pdf_url: z.string(),
    source_url: z.string(),
    artifact_dir: z.string(),
    pdf_path: z.string(),
    source_archive_path: z.string(),
    source_dir: z.string(),
    bibtex_path: z.string(),
    summary_path: z.string(),
    metadata_path: z.string(),
    markdown_path: z.string(),
    html_path: z.string(),
    pdf_size_bytes: z.number(),
    source_size_bytes: z.number(),
    cache_status: z.enum(["built", "hit", "refreshed", "repaired"]),
    processed_at: z.string(),
    last_accessed_at: z.string(),
    processing_notes: z.array(z.string()),
    parser_provenance: z.string().optional(),
  })
  .loose();

type ArxivPersistedRecord = z.infer<typeof arxivPersistedRecordSchema>;

function atomText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function tagTerm(tag: SaxesTagNS): string | undefined {
  const attribute = Object.values(tag.attributes).find((candidate) => candidate.local === "term");
  return attribute?.value;
}

function metadataFromApiXml(arxivId: string, feedXml: string): ArxivMetadata {
  let title = "";
  let abstractText = "";
  let primaryCategory = "";
  let publishedDate = "";
  let updatedDate = "";
  let doi = "";
  let journalRef = "";
  const authors: string[] = [];
  const categories: string[] = [];
  const stack: Array<{ local: string; uri: string }> = [];
  let inEntry = false;
  let activeField: string | null = null;
  let activeLocal = "";
  let activeUri = "";
  let textBuffer = "";
  let pendingAuthorName = "";
  const parseErrors: Error[] = [];

  const parser = new SaxesParser({ xmlns: true });
  parser.on("error", (error) => {
    parseErrors.push(error);
  });
  parser.on("opentag", (tag) => {
    const parent = stack.at(-1);
    if (!inEntry) {
      if (tag.local === "entry") {
        inEntry = true;
        stack.push({ local: tag.local, uri: tag.uri });
      }
      return;
    }
    stack.push({ local: tag.local, uri: tag.uri });
    if (parent?.local === "entry" && tag.uri === ATOM_NAMESPACE) {
      if (tag.local === "title") {
        activeField = "title";
        activeLocal = tag.local;
        activeUri = tag.uri;
        textBuffer = "";
      } else if (tag.local === "summary") {
        activeField = "abstractText";
        activeLocal = tag.local;
        activeUri = tag.uri;
        textBuffer = "";
      } else if (tag.local === "published") {
        activeField = "publishedDate";
        activeLocal = tag.local;
        activeUri = tag.uri;
        textBuffer = "";
      } else if (tag.local === "updated") {
        activeField = "updatedDate";
        activeLocal = tag.local;
        activeUri = tag.uri;
        textBuffer = "";
      } else if (tag.local === "category") {
        const term = atomText(tagTerm(tag) ?? "");
        if (term.length > 0) {
          categories.push(term);
        }
      } else if (tag.local === "author") {
        pendingAuthorName = "";
      }
    }
    if (parent?.local === "author" && tag.uri === ATOM_NAMESPACE && tag.local === "name") {
      activeField = "authorName";
      activeLocal = tag.local;
      activeUri = tag.uri;
      textBuffer = "";
    }
    if (
      parent?.local === "entry" &&
      tag.uri === ARXIV_NAMESPACE &&
      tag.local === "doi"
    ) {
      activeField = "doi";
      activeLocal = tag.local;
      activeUri = tag.uri;
      textBuffer = "";
    }
    if (
      parent?.local === "entry" &&
      tag.uri === ARXIV_NAMESPACE &&
      tag.local === "journal_ref"
    ) {
      activeField = "journalRef";
      activeLocal = tag.local;
      activeUri = tag.uri;
      textBuffer = "";
    }
    if (
      parent?.local === "entry" &&
      tag.uri === ARXIV_NAMESPACE &&
      tag.local === "primary_category"
    ) {
      primaryCategory = atomText(tagTerm(tag) ?? "");
    }
  });
  parser.on("text", (text) => {
    if (activeField !== null) {
      textBuffer += text;
    }
  });
  parser.on("cdata", (text) => {
    if (activeField !== null) {
      textBuffer += text;
    }
  });
  parser.on("closetag", (tag) => {
    stack.pop();
    if (activeField !== null && tag.local === activeLocal && tag.uri === activeUri) {
      const value = atomText(textBuffer);
      if (activeField === "title") title = value;
      else if (activeField === "abstractText") abstractText = value;
      else if (activeField === "publishedDate") publishedDate = value;
      else if (activeField === "updatedDate") updatedDate = value;
      else if (activeField === "doi") doi = value;
      else if (activeField === "journalRef") journalRef = value;
      else if (activeField === "authorName") pendingAuthorName = value;
      activeField = null;
      textBuffer = "";
    }
    if (inEntry && tag.uri === ATOM_NAMESPACE && tag.local === "author") {
      if (pendingAuthorName.length > 0) {
        authors.push(pendingAuthorName);
      }
      pendingAuthorName = "";
    }
    if (inEntry && tag.uri === ATOM_NAMESPACE && tag.local === "entry") {
      inEntry = false;
    }
  });
  parser.write(feedXml).close();
  if (parseErrors.length > 0) {
    throw new Error(`arXiv Atom parse failed: ${parseErrors[0]!.message}`);
  }
  return {
    arxivId,
    title,
    authors,
    abstractText,
    categories,
    primaryCategory,
    publishedDate,
    updatedDate,
    doi,
    journalRef,
    abstractUrl: `https://arxiv.org/abs/${arxivId}`,
    pdfUrl: `https://arxiv.org/pdf/${arxivId}.pdf`,
    sourceUrl: `https://arxiv.org/e-print/${arxivId}`,
  };
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (isMissingFile(error)) {
      return false;
    }
    throw error;
  }
}

async function readMaybe(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) {
      return undefined;
    }
    throw error;
  }
}

async function statSize(path: string): Promise<number> {
  return (await stat(path)).size;
}

type ArxivMetadataErrorCode =
  | "malformed-yaml"
  | "schema-invalid"
  | "repair-artifacts-missing";

class ArxivMetadataError extends Error {
  constructor(
    readonly code: ArxivMetadataErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ArxivMetadataError";
  }
}

type MetadataParseOutcome =
  | { kind: "valid"; document: Document; record: ArxivPersistedRecord }
  | { kind: "malformed-yaml"; message: string }
  | { kind: "schema-invalid"; document: Document };

function parseMetadataOutcome(contents: string): MetadataParseOutcome {
  const document = parseDocument(contents);
  if (document.errors.length > 0) {
    return {
      kind: "malformed-yaml",
      message: document.errors[0]?.message ?? "Invalid arXiv cache metadata YAML",
    };
  }
  const parsed = arxivPersistedRecordSchema.safeParse(document.toJS());
  if (!parsed.success) {
    return { kind: "schema-invalid", document };
  }
  return { kind: "valid", document, record: parsed.data };
}

function serializeDocument(document: Document): string {
  return document.toString({ lineWidth: 0 });
}

function serializeRecord(record: ArxivPersistedRecord): string {
  return stringify(record, {
    defaultStringType: "QUOTE_DOUBLE",
    defaultKeyType: "PLAIN",
    lineWidth: 0,
  });
}

function setRecordFields(document: Document, record: ArxivPersistedRecord): void {
  for (const key of Object.keys(arxivPersistedRecordSchema.shape) as Array<
    keyof ArxivPersistedRecord
  >) {
    document.set(key, record[key]);
  }
}

function metadataFromRecord(record: ArxivPersistedRecord): ArxivMetadata {
  return {
    arxivId: record.arxiv_id,
    title: record.title,
    authors: record.authors,
    abstractText: record.abstract,
    categories: record.categories,
    primaryCategory: record.primary_category,
    publishedDate: record.published_date,
    updatedDate: record.updated_date,
    doi: record.doi,
    journalRef: record.journal_ref,
    abstractUrl: record.abstract_url || `https://arxiv.org/abs/${record.arxiv_id}`,
    pdfUrl: record.pdf_url || `https://arxiv.org/pdf/${record.arxiv_id}.pdf`,
    sourceUrl: record.source_url || `https://arxiv.org/e-print/${record.arxiv_id}`,
  };
}

function buildPersistedRecord(input: {
  metadata: ArxivMetadata;
  artifacts: ArxivLibraryArtifacts;
  pdfSizeBytes: number;
  sourceSizeBytes: number;
  cacheStatus: ArxivLibraryStatus;
  processedAt: string;
  lastAccessedAt: string;
  processingNotes: string[];
  markdownPath?: string;
  htmlPath?: string;
}): ArxivPersistedRecord {
  const { metadata, artifacts } = input;
  return {
    arxiv_id: metadata.arxivId,
    title: metadata.title,
    authors: metadata.authors,
    abstract: metadata.abstractText,
    categories: metadata.categories,
    primary_category: metadata.primaryCategory,
    published_date: metadata.publishedDate,
    updated_date: metadata.updatedDate,
    doi: metadata.doi,
    journal_ref: metadata.journalRef,
    abstract_url: metadata.abstractUrl,
    pdf_url: metadata.pdfUrl,
    source_url: metadata.sourceUrl,
    artifact_dir: artifacts.paperDir,
    pdf_path: artifacts.pdfPath,
    source_archive_path: artifacts.sourceArchivePath,
    source_dir: artifacts.sourceDir,
    bibtex_path: artifacts.bibtexPath,
    summary_path: artifacts.summaryPath,
    metadata_path: artifacts.metadataPath,
    markdown_path: input.markdownPath ?? "",
    html_path: input.htmlPath ?? "",
    pdf_size_bytes: input.pdfSizeBytes,
    source_size_bytes: input.sourceSizeBytes,
    cache_status: input.cacheStatus,
    processed_at: input.processedAt,
    last_accessed_at: input.lastAccessedAt,
    processing_notes: input.processingNotes,
    parser_provenance: CURRENT_PARSER_PROVENANCE,
  };
}

async function collectTexFiles(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectTexFiles(path)));
      continue;
    }
    if (entry.isFile() && entry.name.toLowerCase().endsWith(".tex")) {
      files.push(path);
    }
  }
  return files;
}

async function findMainTexFile(sourceDir: string): Promise<string | undefined> {
  if (!(await fileExists(sourceDir))) return undefined;
  const texFiles = await collectTexFiles(sourceDir);
  const preferred = texFiles.find((path) => /(?:^|\/)(main|paper|article|ms)\.tex$/i.test(path));
  if (preferred) return preferred;

  for (const texFile of texFiles) {
    const snippet = await readMaybe(texFile);
    if (snippet?.includes("\\documentclass")) {
      return texFile;
    }
  }
  return texFiles[0];
}

async function runLocalCommand(
  args: string[],
  timeoutMs = 60_000,
): Promise<CommandExecutionResult> {
  const proc = Bun.spawn(args, {
    stdout: "pipe",
    stderr: "pipe",
  });

  const timeout = setTimeout(() => {
    proc.kill();
  }, timeoutMs);

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  clearTimeout(timeout);

  return {
    stdoutText: stdout,
    stderrText: stderr,
    exitCode,
  };
}

async function ensureDir(path: string): Promise<void> {
  await mkdir(path, { recursive: true });
}

function buildArtifacts(libraryDir: string, arxivId: string): ArxivLibraryArtifacts {
  const paperDir = join(libraryDir, arxivId);
  const artifactName = basename(arxivId);
  return {
    paperDir,
    metadataPath: join(paperDir, "metadata.yaml"),
    summaryPath: join(paperDir, "SUMMARY.md"),
    bibtexPath: join(paperDir, `${artifactName}.bib`),
    pdfPath: join(paperDir, `${artifactName}.pdf`),
    sourceArchivePath: join(paperDir, `${artifactName}_source.tar.gz`),
    sourceDir: join(paperDir, "source"),
    markdownPath: join(paperDir, `${artifactName}.md`),
    htmlPath: join(paperDir, `${artifactName}.html`),
  };
}

function stripVersionSuffix(arxivId: string): string {
  return arxivId.replace(/v\d+$/i, "");
}

function isArxivHost(url: URL): boolean {
  return ARXIV_DOMAINS.some((domain) => hostMatchesDomain(url.hostname, domain));
}

function normalizeArxivId(candidate: string): string | undefined {
  const normalized = stripVersionSuffix(candidate.replace(/\/+$/g, "").trim());
  if (!ARXIV_ID_PATTERN.test(normalized)) return undefined;
  return normalized;
}

export function extractArxivIdFromUrl(url: URL): string | undefined {
  if (!isArxivHost(url)) return undefined;
  const decodedPath = decodeURIComponent(url.pathname);
  const matchers = [
    /^\/abs\/(.+)$/i,
    /^\/pdf\/(.+?)(?:\.pdf)?$/i,
    /^\/src\/(.+)$/i,
    /^\/html\/(.+)$/i,
  ];

  for (const matcher of matchers) {
    const match = decodedPath.match(matcher);
    if (!match) continue;
    const candidate = normalizeArxivId(match[1]!);
    if (candidate) return candidate;
  }

  const direct = decodedPath.replace(/^\/+/, "").trim();
  const normalizedDirect = normalizeArxivId(direct);
  if (normalizedDirect) return normalizedDirect;

  return undefined;
}

export function isArxivLibraryUrl(url: URL): boolean {
  return extractArxivIdFromUrl(url) !== undefined;
}

async function fetchTextOrThrow(fetchImpl: FetchImpl, url: string): Promise<string> {
  const response = await fetchImpl(url);
  if (!response.ok) {
    throw new Error(`arXiv request failed (${response.status} ${response.statusText}) for ${url}`);
  }
  return await response.text();
}

async function fetchBytesOrThrow(fetchImpl: FetchImpl, url: string): Promise<Uint8Array> {
  const response = await fetchImpl(url);
  if (!response.ok) {
    throw new Error(`arXiv request failed (${response.status} ${response.statusText}) for ${url}`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

async function maybeExtractSourceArchive(
  artifacts: ArxivLibraryArtifacts,
  archiveBytes: Uint8Array,
  runCommand: RunCommand,
  arxivId: string,
): Promise<"validated-tar" | "raw-tex"> {
  await ensureDir(artifacts.sourceDir);
  const listing = await runCommand(["tar", "-tzf", artifacts.sourceArchivePath]);
  if (listing.exitCode !== 0) {
    const fallbackTex = join(artifacts.sourceDir, `${basename(arxivId)}.tex`);
    await writeFile(fallbackTex, archiveBytes);
    return "raw-tex";
  }

  const unsafeEntry = listing.stdoutText
    .split(/\r?\n/g)
    .map((line) => line.trim())
    .filter(Boolean)
    .find((entry) => {
      if (entry.startsWith("/")) return true;
      const normalized = entry.replaceAll("\\", "/");
      return normalized.split("/").some((part) => part === "..");
    });
  if (unsafeEntry) {
    throw new Error(`unsafe arXiv source archive entry: ${unsafeEntry}`);
  }

  const extract = await runCommand([
    "tar",
    "-xzf",
    artifacts.sourceArchivePath,
    "-C",
    artifacts.sourceDir,
  ]);
  if (extract.exitCode === 0) return "validated-tar";
  throw new Error(`failed to extract arXiv source archive: ${extract.stderrText.trim()}`);
}

async function maybeConvertTex(
  mainTexPath: string,
  outputPath: string,
  to: "markdown" | "html",
  runCommand: RunCommand,
): Promise<boolean> {
  const args =
    to === "markdown"
      ? ["pandoc", mainTexPath, "--from=latex", "--to=gfm", "--output", outputPath, "--wrap=none"]
      : [
          "pandoc",
          mainTexPath,
          "--from=latex",
          "--to=html5",
          "--output",
          outputPath,
          "--standalone",
          "--mathjax",
        ];
  const result = await runCommand(args);
  return result.exitCode === 0 && (await fileExists(outputPath));
}

function buildBibtex(record: ArxivPersistedRecord): string {
  const metadata = metadataFromRecord(record);
  const firstAuthor = metadata.authors[0]?.split(/\s+/).at(-1) ?? "arxiv";
  const year = metadata.publishedDate.slice(0, 4) || "n.d.";
  const citeKey =
    `${firstAuthor}${year}${metadata.arxivId.replaceAll("/", "").replaceAll(".", "")}`.replaceAll(
      /[^A-Za-z0-9]/g,
      "",
    );
  const lines = [
    `@article{${citeKey},`,
    `  title = {${metadata.title}},`,
    `  author = {${metadata.authors.join(" and ")}},`,
    metadata.journalRef
      ? `  journal = {${metadata.journalRef}},`
      : `  journal = {arXiv preprint arXiv:${metadata.arxivId}},`,
    `  year = {${year}},`,
    `  eprint = {${metadata.arxivId}},`,
    `  archivePrefix = {arXiv},`,
  ];
  if (metadata.primaryCategory) {
    lines.push(`  primaryClass = {${metadata.primaryCategory}},`);
  }
  if (metadata.doi) {
    lines.push(`  doi = {${metadata.doi}},`);
  }
  lines.push(`  url = {${metadata.abstractUrl}},`);
  lines.push("}");
  return lines.join("\n");
}

function buildSummaryMarkdown(input: {
  record: ArxivPersistedRecord;
  artifacts: ArxivLibraryArtifacts;
}): string {
  const { record, artifacts } = input;
  const metadata = metadataFromRecord(record);
  const artifactLines = [
    `- PDF: \`${artifacts.pdfPath}\``,
    `- Source archive: \`${artifacts.sourceArchivePath}\``,
    `- Source directory: \`${artifacts.sourceDir}\``,
    `- BibTeX: \`${artifacts.bibtexPath}\``,
    `- Metadata: \`${artifacts.metadataPath}\``,
    `- Summary: \`${artifacts.summaryPath}\``,
  ];
  if (record.markdown_path) artifactLines.push(`- Markdown: \`${record.markdown_path}\``);
  if (record.html_path) artifactLines.push(`- HTML: \`${record.html_path}\``);

  return [
    `# ${metadata.title || metadata.arxivId}`,
    "",
    `- ArXiv ID: \`${metadata.arxivId}\``,
    `- Cache status: ${record.cache_status}`,
    `- Last accessed: ${record.last_accessed_at}`,
    metadata.authors.length > 0 ? `- Authors: ${metadata.authors.join(", ")}` : "",
    metadata.primaryCategory ? `- Primary category: ${metadata.primaryCategory}` : "",
    metadata.publishedDate ? `- Published: ${metadata.publishedDate}` : "",
    `- Abstract URL: ${metadata.abstractUrl}`,
    "",
    "## Abstract",
    metadata.abstractText.length === 0 ? "No abstract available." : metadata.abstractText,
    "",
    "## Local artifacts",
    ...artifactLines,
    "",
  ]
    .filter((line) => line !== "")
    .join("\n");
}

async function existsConversionPath(path: string): Promise<string | undefined> {
  return (await fileExists(path)) ? path : undefined;
}

async function repairMetadataFromAtom(input: {
  arxivId: string;
  artifacts: ArxivLibraryArtifacts;
  fetchImpl: FetchImpl;
  now: Date;
  existingRecord?: ArxivPersistedRecord;
  existingDocument?: Document;
}): Promise<ArxivPersistedRecord> {
  const { arxivId, artifacts, fetchImpl, now, existingRecord, existingDocument } = input;
  const pdfExists = await fileExists(artifacts.pdfPath);
  const sourceExists = await fileExists(artifacts.sourceArchivePath);
  if (!pdfExists || !sourceExists) {
    throw new ArxivMetadataError(
      "repair-artifacts-missing",
      "arXiv metadata repair requires existing PDF and source artifacts; use overwrite_cache: true for a full refresh.",
    );
  }
  const apiXml = await fetchTextOrThrow(
    fetchImpl,
    `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(arxivId)}&max_results=1`,
  );
  const metadata = metadataFromApiXml(arxivId, apiXml);
  const pdfSizeBytes = await statSize(artifacts.pdfPath);
  const sourceSizeBytes = await statSize(artifacts.sourceArchivePath);
  const markdownPath =
    (await existsConversionPath(existingRecord?.markdown_path || artifacts.markdownPath)) ??
    (await existsConversionPath(artifacts.markdownPath));
  const htmlPath =
    (await existsConversionPath(existingRecord?.html_path || artifacts.htmlPath)) ??
    (await existsConversionPath(artifacts.htmlPath));
  const processedAt = existingRecord?.processed_at || now.toISOString();
  const processingNotes = [
    ...(existingRecord?.processing_notes ?? []),
    "Metadata repaired from arXiv API",
  ];
  const record = buildPersistedRecord({
    metadata,
    artifacts,
    pdfSizeBytes,
    sourceSizeBytes,
    cacheStatus: "repaired",
    processedAt,
    lastAccessedAt: now.toISOString(),
    processingNotes,
    markdownPath,
    htmlPath,
  });
  if (existingDocument !== undefined) {
    setRecordFields(existingDocument, record);
    await writeFile(artifacts.metadataPath, serializeDocument(existingDocument));
  } else {
    await writeFile(artifacts.metadataPath, serializeRecord(record));
  }
  await writeFile(artifacts.bibtexPath, buildBibtex(record));
  await writeFile(artifacts.summaryPath, buildSummaryMarkdown({ record, artifacts }));
  return record;
}

async function ensureArxivArtifacts(input: {
  arxivId: string;
  artifacts: ArxivLibraryArtifacts;
  fetchImpl: FetchImpl;
  runCommand: RunCommand;
  now: Date;
  cacheMode: ArxivCacheMode;
}): Promise<{
  cacheStatus: ArxivLibraryStatus;
  record: ArxivPersistedRecord;
}> {
  const { arxivId, artifacts, fetchImpl, runCommand, now, cacheMode } = input;
  if (cacheMode === "refresh") {
    await rm(artifacts.paperDir, { recursive: true, force: true });
  }
  await ensureDir(artifacts.paperDir);

  const metadataExists = await fileExists(artifacts.metadataPath);
  const summaryExists = await fileExists(artifacts.summaryPath);
  const pdfExists = await fileExists(artifacts.pdfPath);
  const alreadyCached = metadataExists && summaryExists && pdfExists;

  let parsedOutcome: MetadataParseOutcome | undefined;
  if (metadataExists) {
    const existingContents = await readFile(artifacts.metadataPath, "utf8");
    parsedOutcome = parseMetadataOutcome(existingContents);
  }
  const parsedDocument = parsedOutcome?.kind === "valid" || parsedOutcome?.kind === "schema-invalid"
    ? parsedOutcome.document
    : undefined;
  const parsedRecord = parsedOutcome?.kind === "valid" ? parsedOutcome.record : undefined;

  switch (cacheMode) {
    case "metadata-repair": {
      if (parsedRecord?.parser_provenance === CURRENT_PARSER_PROVENANCE && parsedDocument) {
        const nowIso = now.toISOString();
        parsedDocument.set("last_accessed_at", nowIso);
        await writeFile(artifacts.metadataPath, serializeDocument(parsedDocument));
        return {
          cacheStatus: "hit",
          record: { ...parsedRecord, last_accessed_at: nowIso },
        };
      }
      const record = await repairMetadataFromAtom({
        arxivId,
        artifacts,
        fetchImpl,
        now,
        existingRecord: parsedRecord,
        existingDocument: parsedDocument,
      });
      return { cacheStatus: "repaired", record };
    }
    case "default": {
      if (alreadyCached) {
        if (parsedOutcome?.kind === "malformed-yaml") {
          throw new ArxivMetadataError(
            "malformed-yaml",
            `Invalid arXiv cache metadata YAML: ${parsedOutcome.message}`,
          );
        }
        if (parsedOutcome?.kind !== "valid") {
          throw new ArxivMetadataError(
            "schema-invalid",
            "Invalid arXiv cache metadata schema.",
          );
        }
        if (parsedOutcome.record.parser_provenance !== CURRENT_PARSER_PROVENANCE) {
          const record = await repairMetadataFromAtom({
            arxivId,
            artifacts,
            fetchImpl,
            now,
            existingRecord: parsedOutcome.record,
            existingDocument: parsedOutcome.document,
          });
          return { cacheStatus: "repaired", record };
        }
        const nowIso = now.toISOString();
        parsedOutcome.document.set("last_accessed_at", nowIso);
        await writeFile(
          artifacts.metadataPath,
          serializeDocument(parsedOutcome.document),
        );
        return {
          cacheStatus: "hit",
          record: { ...parsedOutcome.record, last_accessed_at: nowIso },
        };
      }
      break;
    }
    case "refresh":
      break;
  }

  const apiXml = await fetchTextOrThrow(
    fetchImpl,
    `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(arxivId)}&max_results=1`,
  );
  const metadata = metadataFromApiXml(arxivId, apiXml);
  const processingNotes = ["Metadata fetched from arXiv API", "PDF downloaded from arXiv"];

  const pdfBytes = await fetchBytesOrThrow(fetchImpl, metadata.pdfUrl);
  await writeFile(artifacts.pdfPath, pdfBytes);

  const sourceBytes = await fetchBytesOrThrow(fetchImpl, metadata.sourceUrl);
  await writeFile(artifacts.sourceArchivePath, sourceBytes);
  processingNotes.push("Source archive downloaded from arXiv");
  const extractionMode = await maybeExtractSourceArchive(
    artifacts,
    sourceBytes,
    runCommand,
    arxivId,
  );
  processingNotes.push(
    extractionMode === "validated-tar"
      ? "Source archive extracted with validated tar paths"
      : "Source payload was not a tar archive; wrote raw source bytes to a .tex fallback",
  );

  let markdownPath: string | undefined;
  let htmlPath: string | undefined;
  const mainTexPath = await findMainTexFile(artifacts.sourceDir);
  if (mainTexPath) {
    if (await maybeConvertTex(mainTexPath, artifacts.markdownPath, "markdown", runCommand)) {
      markdownPath = artifacts.markdownPath;
      processingNotes.push("Pandoc markdown conversion completed");
    }
    if (await maybeConvertTex(mainTexPath, artifacts.htmlPath, "html", runCommand)) {
      htmlPath = artifacts.htmlPath;
      processingNotes.push("Pandoc HTML conversion completed");
    }
  }
  if (!mainTexPath) {
    processingNotes.push("No main LaTeX file found in extracted source");
  }

  const cacheStatus: ArxivLibraryStatus = cacheMode === "refresh" ? "refreshed" : "built";
  const record = buildPersistedRecord({
    metadata,
    artifacts,
    pdfSizeBytes: pdfBytes.byteLength,
    sourceSizeBytes: sourceBytes.byteLength,
    cacheStatus,
    processedAt: now.toISOString(),
    lastAccessedAt: now.toISOString(),
    processingNotes,
    markdownPath,
    htmlPath,
  });
  await writeFile(artifacts.bibtexPath, buildBibtex(record));
  await writeFile(artifacts.metadataPath, serializeRecord(record));
  await writeFile(artifacts.summaryPath, buildSummaryMarkdown({ record, artifacts }));

  return { cacheStatus, record };
}

function formatArxivLibraryOutput(input: {
  cacheStatus: ArxivLibraryStatus;
  artifacts: ArxivLibraryArtifacts;
  record: ArxivPersistedRecord;
}): string {
  const metadata = metadataFromRecord(input.record);
  const summary = [
    `Local arXiv library status: ${input.cacheStatus}`,
    `ArXiv ID: ${metadata.arxivId}`,
    `Title: ${metadata.title || "(unavailable)"}`,
    `Authors: ${metadata.authors.length > 0 ? metadata.authors.join(", ") : "(unavailable)"}`,
    `Primary category: ${metadata.primaryCategory || "(unavailable)"}`,
    `Published: ${metadata.publishedDate || "(unavailable)"}`,
    `Updated: ${metadata.updatedDate || "(unavailable)"}`,
    `DOI: ${metadata.doi || "(unavailable)"}`,
    `Journal reference: ${metadata.journalRef || "(unavailable)"}`,
    `Processed at: ${input.record.processed_at || "(unavailable)"}`,
    `Last accessed: ${input.record.last_accessed_at || "(unavailable)"}`,
    `Artifact directory: ${input.artifacts.paperDir}`,
    `Summary file: ${input.artifacts.summaryPath}`,
    `Metadata file: ${input.artifacts.metadataPath}`,
    `PDF file: ${input.artifacts.pdfPath}`,
    `Source archive file: ${input.artifacts.sourceArchivePath}`,
    `Source directory: ${input.artifacts.sourceDir}`,
    `BibTeX file: ${input.artifacts.bibtexPath}`,
    `Markdown file: ${input.record.markdown_path || "(not generated)"}`,
    `HTML file: ${input.record.html_path || "(not generated)"}`,
  ];
  if (input.record.processing_notes.length > 0) {
    summary.push("Processing notes:");
    for (const note of input.record.processing_notes) {
      summary.push(`- ${note}`);
    }
  }
  if (metadata.abstractText) {
    summary.push("");
    summary.push("Abstract:");
    summary.push(metadata.abstractText);
  }
  return `${summary.join("\n")}\n`;
}

export async function fetchArxivLibraryContent(
  input: FetchArxivLibraryContentInput,
): Promise<WebFetchHandlerResult> {
  const arxivId = extractArxivIdFromUrl(input.url);
  if (!arxivId) {
    throw new Error("unsupported arXiv URL shape for local-library handling");
  }

  const libraryDir = resolveArxivLibraryDir(input.libraryDir);
  const artifacts = buildArtifacts(libraryDir, arxivId);
  const runCommand = input.runCommand ?? runLocalCommand;
  const now = input.now ?? new Date();
  const { cacheStatus, record } = await ensureArxivArtifacts({
    arxivId,
    artifacts,
    fetchImpl: input.fetchImpl ?? fetch,
    runCommand,
    now,
    cacheMode: input.cacheMode,
  });

  return {
    routeName: "arxiv/library",
    sourceUrl: `https://arxiv.org/abs/${arxivId}`,
    content: formatArxivLibraryOutput({
      cacheStatus,
      artifacts,
      record,
    }),
  };
}

function resolveArxivLibraryDir(override?: string): string {
  return (
    override ??
    process.env.WEBFETCH_ARXIV_LIBRARY_DIR ??
    `${process.env.HOME ?? "/tmp"}/.cache/opencode-arxiv-library`
  ).trim();
}
