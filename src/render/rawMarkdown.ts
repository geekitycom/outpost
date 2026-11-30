import { Marked, type Token, type Tokens } from "marked";
import { splitFrontMatter } from "../frontMatter.js";
import {
  viewWikilink,
  WIKILINK_TOKENIZER,
  type Wikilink,
  type WikilinkView,
} from "../wikilinks.js";

const lexer = new Marked({ extensions: [WIKILINK_TOKENIZER] });

/** A wikilink's place in the source: `[start, end)` offsets. */
interface Span {
  start: number;
  end: number;
  link: Wikilink;
}

/**
 * Replace each wikilink in a Markdown source with a standard Markdown link or
 * image, leaving every other byte as it was. Links are found with the same
 * tokenizer the HTML renderer uses, so front matter, code spans, and code
 * blocks stay literal. `resolve` maps a target to a vault-relative path;
 * `origin` (`https://host`) makes site paths absolute.
 */
export function convertWikilinks(
  source: string,
  resolve: (target: string) => string | undefined,
  origin: string,
): string {
  const { body } = splitFrontMatter(source);
  const bodyStart = source.length - body.length;
  // Marked lexes with CRLF and CR turned into LF; map its offsets back.
  const normalized = body.replace(/\r\n|\r/g, "\n");
  const removedAt: number[] = [];
  for (let i = body.indexOf("\r\n"); i >= 0; i = body.indexOf("\r\n", i + 2)) {
    removedAt.push(i - removedAt.length);
  }
  const toSource = (offset: number) =>
    bodyStart + offset + removedAt.filter((at) => at < offset).length;

  const spans: Span[] = [];
  collect(lexer.lexer(normalized), normalized, 0, normalized.length, spans);

  let out = "";
  let cursor = 0;
  for (const span of spans) {
    const start = toSource(span.start);
    out += source.slice(cursor, start) + toMarkdown(viewWikilink(span.link, resolve), origin);
    cursor = toSource(span.end);
  }
  return out + source.slice(cursor);
}

/**
 * Find each wikilink token's offsets in `src` by locating every token's `raw`
 * in order, between `from` and `limit`. Container tokens hold children whose
 * `raw` lost the container's markup (a blockquote's `>`); when a token's
 * `raw` is not found, its children are searched from the same place.
 */
function collect(
  tokens: readonly Token[],
  src: string,
  from: number,
  limit: number,
  out: Span[],
): void {
  let cursor = from;
  for (const token of tokens) {
    const { at, length } = locate(token.raw, src, cursor);
    const found = at >= 0 && at + length <= limit;
    if (found && token.type === "wikilink") {
      out.push({ start: at, end: at + length, link: token["link"] as Wikilink });
    }
    const start = found ? at : cursor;
    const end = found ? at + length : limit;
    collect(children(token), src, start, end, out);
    if (found) cursor = end;
  }
}

/**
 * Where `raw` next occurs in `src` from `cursor`, or `at: -1`. A table cell's
 * tokens arrive with `\|` unescaped to `|`, so that spelling is tried too.
 */
function locate(raw: string, src: string, cursor: number): { at: number; length: number } {
  for (const text of new Set([raw, raw.replaceAll("|", "\\|")])) {
    const at = text === "" ? -1 : src.indexOf(text, cursor);
    if (at >= 0) return { at, length: text.length };
  }
  return { at: -1, length: 0 };
}

/** The tokens nested in `token`, in source order. */
function children(token: Token): Token[] {
  if (token.type === "list") return (token as Tokens.List).items;
  if (token.type === "table") {
    const { header, rows } = token as Tokens.Table;
    return [...header, ...rows.flat()].flatMap((cell) => cell.tokens);
  }
  return "tokens" in token && Array.isArray(token.tokens) ? token.tokens : [];
}

function toMarkdown(view: WikilinkView, origin: string): string {
  if (view.kind === "image") {
    const alt = escapeText(view.alt);
    return view.src === undefined ? alt : `![${alt}](${absolute(view.src, origin)})`;
  }
  const text = escapeText(view.text);
  return view.href === undefined ? text : `[${text}](${absolute(view.href, origin)})`;
}

/**
 * A site path made absolute, or a same-page `#fragment` as is. Parentheses
 * are percent-encoded so they cannot end the link early.
 */
function absolute(url: string, origin: string): string {
  const full = url.startsWith("/") ? origin + url : url;
  return full.replace(/\(/g, "%28").replace(/\)/g, "%29");
}

/** Backslash-escape the characters that would start Markdown syntax. */
function escapeText(text: string): string {
  return text.replace(/[\\`*_[\]<>|]/g, "\\$&");
}
