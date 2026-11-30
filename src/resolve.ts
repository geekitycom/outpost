import { realpathSync, statSync, type Stats } from "node:fs";
import { join, resolve as resolvePathAbs, sep } from "node:path";
import type { EffectiveConfig } from "./domainConfig.js";
import { isPrivateNote } from "./visibility.js";

/** Outcome of resolving a URL path within a domain folder (§3.2). */
export type ResolveResult =
  /**
   * `root` is the domain folder the file was found in. `location` is set when
   * a folder URL is answered by its index file: that file's own URL path,
   * percent-encoded, for a `Content-Location` header.
   */
  | { kind: "file"; path: string; root: string; location?: string }
  | { kind: "redirect"; location: string }
  /**
   * A directory with no index file, in a domain with `directoryListing` on.
   * `root` is the domain folder that owns it; `segments` are the decoded URL
   * path segments from that folder to `dir`.
   */
  | { kind: "directory"; dir: string; root: string; segments: string[] }
  | { kind: "notFound" };

/** Never serve a domain's config.json (§3.2). */
const NEVER_SERVE = "config.json";

/**
 * Extensions tried, in order, when looking for a directory index file. The first
 * `<indexFilename>.<ext>` that exists as a regular file is served (§3.2).
 */
const INDEX_EXTENSIONS = ["html", "htm", "md", "opml", "base", "txt", "js"];

/**
 * False for a path segment that is never served: hidden names (starting with
 * `_` or `.`, which covers `.` and `..`) and `config.json`. The `config.json`
 * check ignores case so a case-variant request (e.g. /Config.json) can't leak
 * it on a case-insensitive filesystem.
 */
export function isServableName(name: string): boolean {
  return (
    !name.startsWith("_") &&
    !name.startsWith(".") &&
    name.toLowerCase() !== NEVER_SERVE
  );
}

function statOrNull(path: string): Stats | null {
  try {
    return statSync(path);
  } catch {
    return null;
  }
}

/**
 * Resolve a request path to a file / redirect / 404 within `domainFolder`.
 *
 * `rawPath` is the request pathname exactly as received (may be percent-encoded
 * and may or may not end in a trailing slash). Security per §3.2:
 *   - reject `..` traversal (including encoded) and any path that escapes the folder,
 *   - reject any segment starting with `_` or `.` (hidden) → 404,
 *   - never serve `config.json` → 404,
 *   - a private Markdown note is absent → 404, or a listing for an index.
 */
export function resolvePath(
  domainFolder: string,
  rawPath: string,
  config: EffectiveConfig,
): ResolveResult {
  const hasTrailingSlash = rawPath.endsWith("/");

  // Split on "/" and decode each segment individually so that an encoded slash
  // (%2F) can never introduce a new path separator.
  const rawSegments = rawPath.split("/");
  const segments: string[] = [];
  for (const raw of rawSegments) {
    if (raw === "") continue; // leading/trailing/double slashes
    let seg: string;
    try {
      seg = decodeURIComponent(raw);
    } catch {
      return { kind: "notFound" }; // malformed percent-encoding
    }
    // Decoding could still yield a separator or empty; treat those as invalid.
    if (seg === "" || seg.includes("/") || seg.includes("\\")) {
      return { kind: "notFound" };
    }
    if (!isServableName(seg)) {
      return { kind: "notFound" };
    }
    segments.push(seg);
  }

  const candidate = join(domainFolder, ...segments);

  // Defense in depth: the resolved absolute path must stay inside the domain folder.
  const folderAbs = resolvePathAbs(domainFolder);
  const candidateAbs = resolvePathAbs(candidate);
  if (candidateAbs !== folderAbs && !candidateAbs.startsWith(folderAbs + sep)) {
    return { kind: "notFound" };
  }

  const st = statOrNull(candidate);
  if (st === null) {
    return { kind: "notFound" };
  }

  if (st.isDirectory()) {
    if (!hasTrailingSlash) {
      // Build the redirect target from the decoded segments; app.ts re-attaches query.
      const location = "/" + [...segments, ""].join("/");
      return { kind: "redirect", location };
    }
    const index = resolveIndex(candidate, folderAbs, config, segments);
    if (
      index.kind === "notFound" &&
      config.directoryListing === true &&
      isInside(candidate, folderAbs)
    ) {
      return { kind: "directory", dir: candidate, root: folderAbs, segments };
    }
    return index;
  }

  if (!st.isFile()) {
    return { kind: "notFound" };
  }

  // Guard against symlink escape (the real path must still be inside the
  // folder), and treat a private note as absent.
  if (!isInside(candidate, folderAbs) || isPrivateNote(candidate, config)) {
    return { kind: "notFound" };
  }

  return { kind: "file", path: candidate, root: folderAbs };
}

/**
 * Resolve a request path against an ordered list of domain roots (§3.2).
 *
 * Each root is tried in turn via {@link resolvePath}; the first result whose
 * kind is not `"notFound"` wins. This lets an earlier root shadow later ones,
 * lets a request fall through to a later root when missing in earlier ones, and
 * short-circuits on the first root that owns the directory (a directory-slash
 * redirect is itself a non-`notFound` result). If every root yields `notFound`,
 * the overall result is `notFound`.
 */
export function resolveInRoots(
  roots: string[],
  rawPath: string,
  config: EffectiveConfig,
): ResolveResult {
  for (const root of roots) {
    const result = resolvePath(root, rawPath, config);
    if (result.kind !== "notFound") {
      return result;
    }
  }
  return { kind: "notFound" };
}

/**
 * Look for `<indexFilename>.<ext>` in a directory and serve the first match.
 * A private Markdown index counts as absent. `segments` are the directory's
 * decoded URL path segments.
 */
function resolveIndex(
  dir: string,
  folderAbs: string,
  config: EffectiveConfig,
  segments: string[],
): ResolveResult {
  for (const ext of INDEX_EXTENSIONS) {
    const name = `${config.indexFilename}.${ext}`;
    const candidate = join(dir, name);
    const st = statOrNull(candidate);
    if (st?.isFile() && isInside(candidate, folderAbs) && !isPrivateNote(candidate, config)) {
      const location = `/${[...segments, name].map(encodeURIComponent).join("/")}`;
      return { kind: "file", path: candidate, root: folderAbs, location };
    }
  }
  return { kind: "notFound" };
}

/**
 * True when `path`'s real location is the domain folder or lives beneath it.
 * Both sides are resolved through `realpathSync` so a symlinked domains root
 * (e.g. macOS `/tmp` → `/private/tmp`) doesn't produce false negatives, while a
 * symlink pointing *out* of the folder is still rejected.
 */
export function isInside(path: string, folderAbs: string): boolean {
  let real: string;
  let folderReal: string;
  try {
    real = realpathSync(path);
    folderReal = realpathSync(folderAbs);
  } catch {
    return false;
  }
  return real === folderReal || real.startsWith(folderReal + sep);
}
