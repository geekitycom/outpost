import { Marked, type Token, type TokenizerExtension } from "marked";
import { splitFrontMatter } from "../frontMatter.js";
import { WIKILINK_TOKENIZER } from "../wikilinks.js";
import { placeTokens } from "./sourceMap.js";

/*
 * Obsidian-flavored Markdown: the Marked tokenizers for the syntax Obsidian
 * adds to Markdown, and the comment stripper. The HTML renderer and the raw
 * Markdown converter both lex with these, so they agree on what is syntax.
 */

/** `==text==`, Obsidian's highlight. `tokens` holds the inner text. */
export interface HighlightToken {
  type: "highlight";
  raw: string;
  tokens: Token[];
}

const HIGHLIGHT = /^==(?=[^\s=])([\s\S]*?[^\s=])==/;

const HIGHLIGHT_TOKENIZER: TokenizerExtension = {
  name: "highlight",
  level: "inline",
  start: (src) => {
    const at = src.indexOf("==");
    return at < 0 ? undefined : at;
  },
  tokenizer(src) {
    const m = HIGHLIGHT.exec(src);
    if (!m) return undefined;
    const token: HighlightToken = {
      type: "highlight",
      raw: m[0],
      tokens: this.lexer.inlineTokens(m[1] ?? ""),
    };
    return token;
  },
};

/**
 * A block id marker, ` ^id`, at the very end of a paragraph or list item.
 * Ids are Latin letters, digits, and dashes, as Obsidian allows.
 */
export interface BlockIdToken {
  type: "blockId";
  raw: string;
  id: string;
}

const BLOCK_ID = /[ \t]+\^([A-Za-z0-9-]+)[ \t]*$/;

const BLOCK_ID_TOKENIZER: TokenizerExtension = {
  name: "blockId",
  level: "inline",
  start: (src) => BLOCK_ID.exec(src)?.index,
  tokenizer(src) {
    const m = BLOCK_ID.exec(src);
    if (m?.index !== 0) return undefined;
    const token: BlockIdToken = { type: "blockId", raw: m[0], id: m[1] ?? "" };
    return token;
  },
};

/** The block id that a paragraph's or list item's inline tokens end with. */
export function trailingBlockId(tokens: readonly Token[] | undefined): string | undefined {
  const last = tokens?.at(-1);
  return last?.type === "blockId" ? (last as BlockIdToken).id : undefined;
}

/**
 * A callout: a blockquote whose first line is `[!type]`, then an optional
 * fold marker (`-` starts it closed, `+` open) and title. `tokens` is the
 * content after that line; `header` is that line without its `>`.
 */
export interface CalloutToken {
  type: "callout";
  raw: string;
  /** Lowercase, as Obsidian matches types without regard to case. */
  kind: string;
  fold: "" | "-" | "+";
  /** The title as written; empty when the line names only the type. */
  title: string;
  titleTokens: Token[];
  header: string;
  tokens: Token[];
}

/** Consecutive lines that each start with `>`. */
const QUOTE_LINES = /^(?: {0,3}>[^\n]*(?:\n|$))+/;
const CALLOUT_HEADER = /^\[!([^\]\s]+)\]([+-]?)[ \t]*(.*)$/;

const CALLOUT_TOKENIZER: TokenizerExtension = {
  name: "callout",
  level: "block",
  start: (src) => /^ {0,3}>[ \t]?\[!/m.exec(src)?.index,
  tokenizer(src) {
    const quote = QUOTE_LINES.exec(src);
    if (!quote) return undefined;
    const lines = quote[0]
      .replace(/\n$/, "")
      .split("\n")
      .map((line) => line.replace(/^ {0,3}>[ \t]?/, ""));
    const header = lines[0] ?? "";
    const m = CALLOUT_HEADER.exec(header);
    if (!m) return undefined;
    const title = (m[3] ?? "").trim();
    const top = this.lexer.state.top;
    this.lexer.state.top = true;
    const tokens = this.lexer.blockTokens(lines.slice(1).join("\n"), []);
    this.lexer.state.top = top;
    const token: CalloutToken = {
      type: "callout",
      raw: quote[0],
      kind: (m[1] ?? "").toLowerCase(),
      fold: (m[2] ?? "") as CalloutToken["fold"],
      title,
      titleTokens: this.lexer.inline(title, []),
      header,
      tokens,
    };
    return token;
  },
};

/** A callout's title: its own, else its type with a capital first letter. */
export function calloutTitle(token: CalloutToken): string {
  return token.title || token.kind.charAt(0).toUpperCase() + token.kind.slice(1);
}

/** Every Obsidian tokenizer, for the HTML renderer and the raw converter. */
export const OBSIDIAN_TOKENIZERS: readonly TokenizerExtension[] = [
  CALLOUT_TOKENIZER,
  WIKILINK_TOKENIZER,
  HIGHLIGHT_TOKENIZER,
  BLOCK_ID_TOKENIZER,
];

/** A lexer that knows Obsidian syntax; renders nothing. */
export const obsidianLexer = new Marked({ extensions: [...OBSIDIAN_TOKENIZERS] });

const CODE_TYPES = new Set(["code", "codespan"]);

/**
 * Remove every Obsidian comment from a note's body; front matter is kept as
 * is. A comment opens at `%%` outside code and closes at the next `%%`, on
 * the same line or any later one. A comment that never closes runs to the
 * end of the note, as Obsidian's Reading view hides it. Code spans and code
 * blocks are never touched.
 */
export function stripComments(source: string): string {
  const { body } = splitFrontMatter(source);
  const head = source.slice(0, source.length - body.length);
  let text = body;
  let code = codeRanges(text);
  for (let from = 0; ; ) {
    const open = nextOpener(text, from, code);
    if (open < 0) return head + text;
    const close = text.indexOf("%%", open + 2);
    if (close < 0) return head + text.slice(0, open);
    const end = close + 2;
    const removed = text.slice(open, end);
    text = text.slice(0, open) + text.slice(end);
    // A comment can hide a fence or a backtick that changed what is code.
    code = /[`~\n]/.test(removed)
      ? codeRanges(text)
      : code.map(([s, e]) => (s >= end ? [s - removed.length, e - removed.length] : [s, e]));
    from = open;
  }
}

/** The first `%%` at or after `from` that is not inside a code range. */
function nextOpener(text: string, from: number, code: [number, number][]): number {
  for (let at = text.indexOf("%%", from); at >= 0; at = text.indexOf("%%", at + 1)) {
    const inside = code.find(([s, e]) => at >= s && at < e);
    if (inside === undefined) return at;
    at = inside[1] - 1;
  }
  return -1;
}

/** Each code span's and code block's `[start, end)` in `text`. */
function codeRanges(text: string): [number, number][] {
  if (!text.includes("%%")) return [];
  return placeTokens(text, obsidianLexer)
    .filter((p) => CODE_TYPES.has(p.token.type))
    .map((p) => [p.start, p.end]);
}
