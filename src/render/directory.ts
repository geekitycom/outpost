import { readdirSync, statSync, type Stats } from "node:fs";
import { join } from "node:path";
import type { EffectiveConfig } from "../domainConfig.js";
import { effectiveExtension } from "../mime.js";
import { isInside, isServableName } from "../resolve.js";
import type { ServeRequest } from "../serve.js";
import { servedMeta } from "../visibility.js";
import { wantsRawMarkdown } from "./markdown.js";
import { absolute, escapeText } from "./rawMarkdown.js";
import {
  DIRECTORY_FALLBACK,
  loadTemplateSource,
  renderTemplate,
} from "./templates.js";

/** One row of a directory listing, as the `directory` template sees it. */
export interface DirectoryEntry {
  name: string;
  /** Absolute URL path, percent-encoded per segment; directories end in `/`. */
  href: string;
  isDirectory: boolean;
  /** A note's front matter `title`, if it has one. */
  title: string | undefined;
  /** Bytes, for files only. */
  size: number | undefined;
  /** `size` for people (e.g. `1.2 KB`); empty for directories. */
  sizeText: string;
  /** ISO 8601 modification time. */
  modified: string;
  /** `modified` for people: `YYYY-MM-DD HH:MM` UTC. */
  modifiedText: string;
}

/**
 * Render the listing of `dir`, which lives in the domain folder `root` at the
 * decoded URL path `segments`. The HTML page comes from the first
 * `_templates/directory.eta` across `roots`, else {@link DIRECTORY_FALLBACK}.
 * A request that asks for raw Markdown, by the rules a note's raw Markdown
 * follows, gets a Markdown list of links instead.
 */
export function renderDirectory(
  dir: string,
  root: string,
  segments: string[],
  roots: string[],
  config: EffectiveConfig,
  request: ServeRequest = {},
): Response {
  const entries = listEntries(dir, root, segments, config);
  const path = `/${segments.map((s) => `${s}/`).join("")}`;
  const parent =
    segments.length === 0 ? undefined : hrefFor(segments.slice(0, -1), true);
  if (wantsRawMarkdown(request)) {
    return new Response(markdownListing(path, parent, entries, config, request.origin ?? ""), {
      status: 200,
      headers: { "content-type": "text/markdown; charset=utf-8" },
    });
  }
  const source = loadTemplateSource(roots, "directory") ?? DIRECTORY_FALLBACK;
  const html = renderTemplate(source, { title: path, path, parent, entries }, roots);
  return new Response(html, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

/**
 * A listing as Markdown: the path as a heading, a link to the parent folder,
 * then one link per entry. A folder shows its name and `/`; a note shows its
 * front matter `title`, else its name without `.md`; another file shows its
 * name. Links are absolute, after `origin`, as in converted raw Markdown.
 */
function markdownListing(
  path: string,
  parent: string | undefined,
  entries: DirectoryEntry[],
  config: EffectiveConfig,
  origin: string,
): string {
  const link = (text: string, href: string) => `- [${escapeText(text)}](${absolute(href, origin)})`;
  const lines = [`# ${escapeText(path)}`, ""];
  if (parent !== undefined) lines.push(link("../", parent));
  for (const e of entries) {
    const isNote = !e.isDirectory && effectiveExtension(e.name, config) === ".md";
    const text = e.isDirectory
      ? `${e.name}/`
      : (e.title ?? (isNote ? e.name.replace(/\.md$/i, "") : e.name));
    lines.push(link(text, e.href));
  }
  return `${lines.join("\n")}\n`;
}

/**
 * The entries a visitor could open: names the resolver serves, that are
 * regular files or directories, whose real path stays inside `root`, and
 * that are not private notes.
 * Directories first, then files, each by name ignoring case.
 */
function listEntries(
  dir: string,
  root: string,
  segments: string[],
  config: EffectiveConfig,
): DirectoryEntry[] {
  const entries: DirectoryEntry[] = [];
  for (const name of readdirSync(dir)) {
    if (!isServableName(name)) continue;
    const full = join(dir, name);
    let st: Stats;
    try {
      st = statSync(full);
    } catch {
      continue; // e.g. a dangling symlink
    }
    const isDirectory = st.isDirectory();
    if (!(isDirectory || st.isFile()) || !isInside(full, root)) continue;
    const meta = isDirectory ? undefined : servedMeta(full, config);
    if (!isDirectory && meta === undefined) continue;
    entries.push({
      name,
      href: hrefFor([...segments, name], isDirectory),
      isDirectory,
      title: meta?.title,
      size: isDirectory ? undefined : st.size,
      sizeText: isDirectory ? "" : formatSize(st.size),
      modified: st.mtime.toISOString(),
      modifiedText: st.mtime.toISOString().slice(0, 16).replace("T", " "),
    });
  }
  return entries.sort(
    (a, b) =>
      Number(b.isDirectory) - Number(a.isDirectory) ||
      a.name.localeCompare(b.name, undefined, { sensitivity: "accent" }),
  );
}

function hrefFor(segments: string[], isDirectory: boolean): string {
  const path = `/${segments.map(encodeURIComponent).join("/")}`;
  return isDirectory && segments.length > 0 ? `${path}/` : path;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}
