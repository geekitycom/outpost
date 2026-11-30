import { closeSync, openSync, readSync, statSync } from "node:fs";
import type { EffectiveConfig } from "./domainConfig.js";
import {
  FRONT_MATTER_MAX_BYTES,
  frontMatterVisibility,
  splitFrontMatter,
  type Visibility,
} from "./frontMatter.js";
import { effectiveExtension } from "./mime.js";

/** Each note's front-matter visibility, valid while its mtime and size hold. */
const cache = new Map<
  string,
  { mtimeMs: number; size: number; visibility: Visibility | undefined }
>();

/**
 * True when `path` is a Markdown note the public site must treat as absent:
 * its front matter, or else the domain's `defaultVisibility`, makes it
 * private. Other file types are never private. A note that cannot be read is
 * private.
 */
export function isPrivateNote(path: string, config: EffectiveConfig): boolean {
  if (effectiveExtension(path, config) !== ".md") return false;
  let visibility: Visibility | undefined;
  try {
    visibility = cachedVisibility(path);
  } catch {
    return true;
  }
  return (visibility ?? config.defaultVisibility ?? "public") === "private";
}

function cachedVisibility(path: string): Visibility | undefined {
  const { mtimeMs, size } = statSync(path);
  const hit = cache.get(path);
  if (hit?.mtimeMs === mtimeMs && hit.size === size) return hit.visibility;
  const { data, malformed } = splitFrontMatter(readHead(path, size));
  if (malformed) {
    console.warn(`Outpost: ${path} has malformed front matter; serving it as private`);
  }
  const visibility = frontMatterVisibility(data, malformed);
  cache.set(path, { mtimeMs, size, visibility });
  return visibility;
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
