import { readFileSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import type { EffectiveConfig } from "../domainConfig.js";
import { frontMatterVisibility, splitFrontMatter } from "../frontMatter.js";
import { vaultIndex } from "../vault.js";
import { parseWikilink } from "../wikilinks.js";

/**
 * A file as a base sees it: one row of a view, or `this`. `path` is
 * vault-relative with POSIX separators; `folder` is `/` at the vault root.
 */
export interface Note {
  path: string;
  name: string;
  basename: string;
  folder: string;
  ext: string;
  size: number;
  ctime: Date;
  mtime: Date;
  /** Front matter, as parsed YAML; empty for a file that is not a note. */
  properties: Record<string, unknown>;
  /** Front matter `tags` and inline `#tags`, without `#`. */
  tags: string[];
  /** Wikilink targets in the body and the front matter, as written. */
  links: string[];
}

/** What a note's content contributes, valid while its mtime and size hold. */
interface Parsed {
  mtimeMs: number;
  size: number;
  ctime: Date;
  public: boolean | undefined;
  properties: Record<string, unknown>;
  tags: string[];
  links: string[];
}

const cache = new Map<string, Parsed>();

/**
 * The public Markdown notes of the vault at `root`, the rows a base can show.
 * The file list comes from {@link vaultIndex}, which already drops hidden
 * names and private notes. Each note is read once and then reused until its
 * mtime or size changes.
 */
export function vaultNotes(root: string, config: EffectiveConfig): Note[] {
  const notes: Note[] = [];
  for (const path of vaultIndex(root, config).files) {
    if (!path.toLowerCase().endsWith(".md")) continue;
    const note = readNote(root, path, config);
    if (note !== undefined) notes.push(note);
  }
  return notes;
}

/**
 * The file at vault path `path` as a {@link Note}, or `undefined` when it
 * cannot be read or is a private note. A file that is not Markdown has no
 * properties, tags, or links.
 */
export function readNote(
  root: string,
  path: string,
  config: EffectiveConfig,
): Note | undefined {
  const full = join(root, ...path.split("/"));
  let parsed: Parsed;
  try {
    parsed = parse(full, path.toLowerCase().endsWith(".md"));
  } catch {
    return undefined;
  }
  if (parsed.public === false) return undefined;
  if (parsed.public === undefined && config.defaultVisibility === "private") return undefined;
  const name = posix.basename(path);
  const dot = name.lastIndexOf(".");
  const folder = posix.dirname(path);
  return {
    path,
    name,
    basename: dot > 0 ? name.slice(0, dot) : name,
    folder: folder === "." ? "/" : folder,
    ext: dot > 0 ? name.slice(dot + 1) : "",
    size: parsed.size,
    ctime: parsed.ctime,
    mtime: new Date(parsed.mtimeMs),
    properties: parsed.properties,
    tags: parsed.tags,
    links: parsed.links,
  };
}

function parse(full: string, isMarkdown: boolean): Parsed {
  const st = statSync(full);
  const hit = cache.get(full);
  if (hit?.mtimeMs === st.mtimeMs && hit.size === st.size) return hit;
  let parsed: Parsed = {
    mtimeMs: st.mtimeMs,
    size: st.size,
    ctime: st.birthtimeMs > 0 ? st.birthtime : st.ctime,
    public: true,
    properties: {},
    tags: [],
    links: [],
  };
  if (isMarkdown) {
    const { data, body, malformed } = splitFrontMatter(readFileSync(full, "utf8"));
    const visibility = frontMatterVisibility(data, malformed);
    const properties = data ?? {};
    parsed = {
      ...parsed,
      public: visibility === undefined ? undefined : visibility === "public",
      properties,
      tags: unique([...frontMatterTags(properties.tags), ...inlineTags(body)]),
      links: unique([...linksIn(stringsIn(properties).join("\n")), ...linksIn(stripCode(body))]),
    };
  }
  cache.set(full, parsed);
  return parsed;
}

function unique(items: string[]): string[] {
  return [...new Set(items)];
}

function frontMatterTags(value: unknown): string[] {
  const items = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[,\s]+/) : [];
  return items
    .filter((t): t is string => typeof t === "string")
    .map((t) => t.trim().replace(/^#/, ""))
    .filter((t) => t !== "");
}

/** Fenced code blocks and inline code spans, blanked so they hold no tags or links. */
function stripCode(body: string): string {
  return body
    .replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, "")
    .replace(/`[^`\n]*`/g, "");
}

/** `#tag` after whitespace or at a line start, holding at least one non-digit. */
function inlineTags(body: string): string[] {
  const tags: string[] = [];
  for (const m of stripCode(body).matchAll(/(?:^|\s)#([\p{L}\p{N}_/-]+)/gu)) {
    const tag = m[1]!;
    if (/[^\d]/.test(tag)) tags.push(tag);
  }
  return tags;
}

function linksIn(text: string): string[] {
  const links: string[] = [];
  for (let i = text.indexOf("[["); i >= 0; i = text.indexOf("[[", i + 2)) {
    const parsed = parseWikilink(text.slice(i));
    if (parsed && parsed.link.target !== "") links.push(parsed.link.target);
  }
  return links;
}

function stringsIn(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(stringsIn);
  if (value !== null && typeof value === "object") return Object.values(value).flatMap(stringsIn);
  return [];
}
