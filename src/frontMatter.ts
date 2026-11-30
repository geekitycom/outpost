import { parseDocument } from "yaml";

/** Whether a Markdown note is served to the public site. */
export type Visibility = "public" | "private";

/**
 * A front matter block must close within this many bytes from the start of
 * the file, so a reader can decide a note's visibility from the file's head.
 */
export const FRONT_MATTER_MAX_BYTES = 64 * 1024;

export interface FrontMatter {
  /** The block's YAML mapping; `undefined` with no block or a malformed one. */
  data: Record<string, unknown> | undefined;
  /** The source after the block; the whole source when there is none. */
  body: string;
  /** A block is delimited but is not valid YAML, or is not a mapping. */
  malformed: boolean;
}

const OPEN = /^\uFEFF?---[ \t]*\r?\n/;
const CLOSE = /^(?:---|\.\.\.)[ \t]*\r?$/;

/**
 * Split a Markdown source into its front matter and body. A block starts with
 * a `---` first line (after an optional BOM) and ends at a `---` or `...`
 * line that ends within {@link FRONT_MATTER_MAX_BYTES}. A block that never
 * closes there is not front matter. An empty block is an empty mapping.
 */
export function splitFrontMatter(source: string): FrontMatter {
  const none: FrontMatter = { data: undefined, body: source, malformed: false };
  const open = OPEN.exec(source);
  if (!open) return none;
  for (let start = open[0].length; start <= FRONT_MATTER_MAX_BYTES; ) {
    const nl = source.indexOf("\n", start);
    const lineEnd = nl < 0 ? source.length : nl;
    if (CLOSE.test(source.slice(start, lineEnd))) {
      const end = nl < 0 ? source.length : nl + 1;
      if (Buffer.byteLength(source.slice(0, end)) > FRONT_MATTER_MAX_BYTES) return none;
      return { ...parseMapping(source.slice(open[0].length, start)), body: source.slice(end) };
    }
    if (nl < 0) return none;
    start = nl + 1;
  }
  return none;
}

function parseMapping(yaml: string): Pick<FrontMatter, "data" | "malformed"> {
  const malformed = { data: undefined, malformed: true };
  try {
    const doc = parseDocument(yaml);
    if (doc.errors.length > 0) return malformed;
    const value: unknown = doc.toJS();
    if (value === null || value === undefined) return { data: {}, malformed: false };
    if (typeof value !== "object" || Array.isArray(value)) return malformed;
    return { data: value as Record<string, unknown>, malformed: false };
  } catch {
    return malformed;
  }
}

/**
 * What the front matter says about visibility, or `undefined` when it says
 * nothing. Keys match `public` and `private` ignoring case. Private wins every
 * conflict, and a malformed block is private.
 */
export function frontMatterVisibility(
  data: Record<string, unknown> | undefined,
  malformed: boolean,
): Visibility | undefined {
  if (malformed) return "private";
  const flags = (name: string) =>
    Object.entries(data ?? {})
      .filter(([key]) => key.toLowerCase() === name)
      .map(([, value]) => flag(value));
  const pub = flags("public");
  const priv = flags("private");
  if (priv.includes(true) || pub.includes(false)) return "private";
  if (pub.includes(true) || priv.includes(false)) return "public";
  return undefined;
}

/** A note's visibility: its front matter's say, else `defaultVisibility`. */
export function noteVisibility(
  data: Record<string, unknown> | undefined,
  malformed: boolean,
  defaultVisibility: Visibility,
): Visibility {
  return frontMatterVisibility(data, malformed) ?? defaultVisibility;
}

/** The value of key `name` as a non-empty trimmed string, else `undefined`. */
export function frontMatterString(
  data: Record<string, unknown> | undefined,
  name: string,
): string | undefined {
  const value = data?.[name];
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text === "" ? undefined : text;
}

/**
 * A note's aliases: `aliases`, then `alias`, each a YAML list or a single
 * string, as Obsidian accepts. Numbers count as text; empty entries are dropped.
 */
export function frontMatterAliases(data: Record<string, unknown> | undefined): string[] {
  const out: string[] = [];
  for (const name of ["aliases", "alias"]) {
    const value = data?.[name];
    const items: unknown[] = Array.isArray(value) ? value : [value];
    for (const item of items) {
      if (typeof item !== "string" && typeof item !== "number") continue;
      const text = String(item).trim();
      if (text !== "") out.push(text);
    }
  }
  return out;
}

/** `true`, `1`, `"true"`, `"1"` → true; their opposites → false; else unset. */
function flag(value: unknown): boolean | undefined {
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  if (typeof value !== "string") return undefined;
  const text = value.toLowerCase();
  if (text === "true" || text === "1") return true;
  if (text === "false" || text === "0") return false;
  return undefined;
}
