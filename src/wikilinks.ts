import { extname, posix } from "node:path";
import type { TokenizerExtension } from "marked";

/**
 * An Obsidian wikilink as written: `[[target#heading|alias]]`, or an embed
 * `![[target|alias]]`. `target` is empty for a same-page link (`[[#Heading]]`).
 */
export interface Wikilink {
  embed: boolean;
  target: string;
  /** Heading path (`[[Note#A#B]]` → `["A", "B"]`); the last one is the anchor. */
  headings: string[];
  /** A block reference's id (`[[Note#^id]]` → `"id"`); it wins over headings. */
  block: string | undefined;
  alias: string | undefined;
}

/**
 * Matches a wikilink at the start of the input. Adapted from Quartz's
 * reference regex: target, then one or more `#heading` parts, then an alias
 * separated by `|` (or `\|`, as it arrives inside a Markdown table).
 */
const WIKILINK = /^(!?)\[\[([^[\]|#\\]+)?((?:#+[^[\]|#\\]+)*)(\\?\|[^[\]#]*)?\]\]/;

/** Parse the wikilink at the start of `src`, with its raw length. */
export function parseWikilink(
  src: string,
): { link: Wikilink; raw: string } | undefined {
  const m = WIKILINK.exec(src);
  if (!m) return undefined;
  const target = (m[2] ?? "").trim();
  const parts = (m[3] ?? "").split("#").map((h) => h.trim());
  const headings = parts.filter((h) => h !== "" && !h.startsWith("^"));
  const block = parts.filter((h) => h.length > 1 && h.startsWith("^")).at(-1)?.slice(1);
  if (target === "" && headings.length === 0 && !m[3]) return undefined;
  const alias = m[4]?.replace(/^\\?\|/, "").trim();
  return {
    raw: m[0],
    link: {
      embed: m[1] === "!",
      target,
      headings,
      block,
      alias: alias === "" ? undefined : alias,
    },
  };
}

/**
 * The Marked tokenizer for wikilinks, shared by the HTML renderer and the raw
 * Markdown converter so both find the same links. Tokens carry the parsed
 * {@link Wikilink} as `link`.
 */
export const WIKILINK_TOKENIZER: TokenizerExtension = {
  name: "wikilink",
  level: "inline",
  start: (src: string) => {
    const i = src.indexOf("[[");
    if (i < 0) return undefined;
    return i > 0 && src[i - 1] === "!" ? i - 1 : i;
  },
  tokenizer: (src: string) => {
    const parsed = parseWikilink(src);
    if (!parsed) return undefined;
    return { type: "wikilink", raw: parsed.raw, link: parsed.link };
  },
};

const IMAGE_EXTENSIONS = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".avif", ".bmp",
]);

/** True for a path or link target that names an image file. */
export function isImagePath(path: string): boolean {
  return IMAGE_EXTENSIONS.has(extname(path).toLowerCase());
}

/** True for `![[x.png]]` and other embeds of an image file. */
export function isImageEmbed(link: Wikilink): boolean {
  return link.embed && isImagePath(link.target);
}

/**
 * What a wikilink shows and where it points, for any output format. A URL is
 * a site path (`/a%20b.md#heading`) or a same-page fragment (`#heading`), and
 * `undefined` when the target resolves to no file.
 */
export type WikilinkView =
  | { kind: "link"; text: string; href: string | undefined }
  | {
      kind: "image";
      alt: string;
      src: string | undefined;
      width: string | undefined;
      height: string | undefined;
    };

/**
 * Decide what `link` renders as. `resolve` maps a target to a vault-relative
 * path. Image embeds become images; other embeds become plain links. A note
 * or base embed that stands alone in its paragraph is transcluded instead,
 * by the renderers (see `render/embeds.ts`).
 */
export function viewWikilink(
  link: Wikilink,
  resolve: (target: string) => string | undefined,
): WikilinkView {
  const heading = link.headings.at(-1);
  const fragment =
    link.block !== undefined
      ? `^${encodeURIComponent(link.block)}`
      : heading === undefined
        ? ""
        : encodeURIComponent(slugify(heading));
  const hash = fragment === "" ? "" : `#${fragment}`;
  const block = link.block === undefined ? [] : [`^${link.block}`];
  const shown = [link.target.replace(/\.md$/i, ""), ...link.headings, ...block]
    .filter((part) => part !== "")
    .join(" > ");
  const text = link.alias ?? shown;

  if (link.target === "") return { kind: "link", text, href: hash || "#" };

  const path = resolve(link.target);
  const url =
    path === undefined
      ? undefined
      : `/${path.split("/").map(encodeURIComponent).join("/")}`;

  if (isImageEmbed(link)) {
    const { alt, width, height } = imageAlias(link.alias);
    return { kind: "image", alt: alt ?? link.target, src: url, width, height };
  }
  return { kind: "link", text, href: url === undefined ? undefined : url + hash };
}

/** Split an image embed's `alt|300x200` alias into alt text and size. */
function imageAlias(alias: string | undefined): {
  alt: string | undefined;
  width: string | undefined;
  height: string | undefined;
} {
  const parts = alias === undefined ? [] : alias.split("|");
  const size = /^(\d+)(?:x(\d+))?$/.exec(parts.at(-1)?.trim() ?? "");
  if (size) parts.pop();
  const alt = parts.join("|").trim();
  return { alt: alt === "" ? undefined : alt, width: size?.[1], height: size?.[2] };
}

/** Case- and normalization-insensitive comparison key for a path or alias. */
export function nameKey(path: string): string {
  return path.normalize("NFC").toLowerCase();
}

/** Comparison keys per file list, so a page's links key the vault once. */
const keyedLists = new WeakMap<
  readonly string[],
  { path: string; key: string }[]
>();

function keyedFiles(files: readonly string[]): { path: string; key: string }[] {
  let keyed = keyedLists.get(files);
  if (keyed === undefined) {
    keyed = files.map((path) => ({ path, key: nameKey(path) }));
    keyedLists.set(files, keyed);
  }
  return keyed;
}

/** How many of `dirs`, from the start, are also `path`'s leading folders. */
function sharedFolders(path: string, dirs: readonly string[]): number {
  const folders = path.split("/").slice(0, -1);
  let n = 0;
  while (n < dirs.length && n < folders.length && folders[n] === dirs[n]) n++;
  return n;
}

function segmentCount(path: string): number {
  return path.split("/").length;
}

/**
 * Resolve a wikilink target to one of `files` the way Obsidian does, or
 * `undefined` when nothing matches.
 *
 * `files` are the vault's servable files as vault-relative POSIX paths;
 * `sourcePath` is the linking page's vault-relative path. Matching ignores
 * case and Unicode normalization.
 *
 * - `/x` names a vault-root path; `./x` and `../x` are relative to the
 *   source's folder and never escape the vault. Neither falls back to a search.
 * - Otherwise an exact vault-root path wins, then any file whose path ends
 *   with the target on a whole segment boundary.
 * - Each form tries the target as written, then with `.md` appended.
 * - Only when no path matches, a note whose `aliases` (keyed in `aliases`
 *   by {@link nameKey}) include the target.
 * - Among several suffix or alias matches, the one sharing the most leading
 *   folders with the source wins, then the shallowest, then the first by
 *   path. Obsidian publishes no tie-break; this one matches what it was seen
 *   to do (`[[Dup]]` from `y/Source.md` opens `y/z/Dup.md` over `x/Dup.md`).
 */
export function resolveWikilink(
  target: string,
  sourcePath: string,
  files: readonly string[],
  aliases: ReadonlyMap<string, readonly string[]> = new Map(),
): string | undefined {
  const t = target.trim();
  if (t === "") return undefined;
  const keyed = keyedFiles(files);
  const exact = (path: string) => {
    for (const name of [nameKey(path), `${nameKey(path)}.md`]) {
      const hit = keyed.find((f) => f.key === name);
      if (hit) return hit.path;
    }
    return undefined;
  };

  if (t.startsWith("/")) return exact(t.slice(1));
  if (t.startsWith("./") || t.startsWith("../")) {
    const joined = posix.normalize(posix.join(posix.dirname(sourcePath), t));
    if (joined === ".." || joined.startsWith("../")) return undefined;
    return exact(joined);
  }

  const found = exact(t);
  if (found !== undefined) return found;
  const suffixes = [`/${nameKey(t)}`, `/${nameKey(t)}.md`];
  const matches = keyed
    .filter((f) => suffixes.some((s) => f.key.endsWith(s)))
    .map((f) => f.path);
  if (matches.length > 0) return nearest(matches, sourcePath);
  const claims = aliases.get(nameKey(t));
  return claims === undefined ? undefined : nearest(claims, sourcePath);
}

/** The candidate {@link resolveWikilink}'s tie-break picks for `sourcePath`. */
function nearest(paths: readonly string[], sourcePath: string): string | undefined {
  const sourceDirs = nameKey(sourcePath).split("/").slice(0, -1);
  const shared = (path: string) => sharedFolders(nameKey(path), sourceDirs);
  return [...paths].sort(
    (a, b) =>
      shared(b) - shared(a) ||
      segmentCount(a) - segmentCount(b) ||
      (nameKey(a) < nameKey(b) ? -1 : nameKey(a) > nameKey(b) ? 1 : 0),
  )[0];
}

/**
 * The anchor id for a heading's plain text, shared by rendered headings and
 * `#Heading` link fragments: NFC, lowercase, only letters, digits, spaces and
 * hyphens kept, whitespace runs become `-`.
 */
export function slugify(text: string): string {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s-]/gu, "")
    .trim()
    .replace(/\s+/g, "-");
}
