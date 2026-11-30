import { closeSync, openSync, readSync, statSync } from "node:fs";
import type { EffectiveConfig } from "./domainConfig.js";
import {
  FRONT_MATTER_MAX_BYTES,
  frontMatterAliases,
  frontMatterString,
  frontMatterVisibility,
  splitFrontMatter,
  type Visibility,
} from "./frontMatter.js";
import { effectiveExtension } from "./mime.js";

/** What the site reads from a file's front matter. */
export interface NoteMeta {
  /** `undefined` when the front matter does not say. */
  visibility: Visibility | undefined;
  /** The `title` property. */
  title: string | undefined;
  /** The `aliases` and `alias` properties. */
  aliases: readonly string[];
}

/** A file that is not a Markdown note: no front matter to read. */
const NO_META: NoteMeta = { visibility: undefined, title: undefined, aliases: [] };

/** Each note's front matter, valid while its mtime and size hold. */
const cache = new Map<string, { mtimeMs: number; size: number; meta: NoteMeta }>();

/**
 * True when `path` is a Markdown note the public site must treat as absent:
 * its front matter, or else the domain's `defaultVisibility`, makes it
 * private. Other file types are never private. A note that cannot be read is
 * private.
 */
export function isPrivateNote(path: string, config: EffectiveConfig): boolean {
  return servedMeta(path, config) === undefined;
}

/**
 * The front matter of a file the public site serves, or `undefined` when
 * {@link isPrivateNote} holds. A file that is not a Markdown note has no
 * front matter. One cached read answers visibility, title, and aliases.
 */
export function servedMeta(path: string, config: EffectiveConfig): NoteMeta | undefined {
  if (effectiveExtension(path, config) !== ".md") return NO_META;
  let meta: NoteMeta;
  try {
    meta = cachedMeta(path);
  } catch {
    return undefined;
  }
  const visibility = meta.visibility ?? config.defaultVisibility ?? "public";
  return visibility === "private" ? undefined : meta;
}

function cachedMeta(path: string): NoteMeta {
  const { mtimeMs, size } = statSync(path);
  const hit = cache.get(path);
  if (hit?.mtimeMs === mtimeMs && hit.size === size) return hit.meta;
  const { data, malformed } = splitFrontMatter(readHead(path, size));
  if (malformed) {
    console.warn(`Outpost: ${path} has malformed front matter; serving it as private`);
  }
  const meta: NoteMeta = {
    visibility: frontMatterVisibility(data, malformed),
    title: frontMatterString(data, "title"),
    aliases: frontMatterAliases(data),
  };
  cache.set(path, { mtimeMs, size, meta });
  return meta;
}

/**
 * The file's first {@link FRONT_MATTER_MAX_BYTES}, as whole lines when the
 * file is longer: enough to find any front matter block that closes in time.
 */
function readHead(path: string, size: number): string {
  const buffer = Buffer.alloc(Math.min(size, FRONT_MATTER_MAX_BYTES));
  const fd = openSync(path, "r");
  let length: number;
  try {
    length = readSync(fd, buffer, 0, buffer.length, 0);
  } finally {
    closeSync(fd);
  }
  const head = buffer.toString("utf8", 0, length);
  return size > length ? head.slice(0, head.lastIndexOf("\n") + 1) : head;
}
