import { Marked } from "marked";
import { splitFrontMatter } from "../frontMatter.js";
import { WIKILINK_TOKENIZER } from "../wikilinks.js";
import { placeTokens } from "./sourceMap.js";

/**
 * Obsidian-flavored Markdown: the Marked tokenizers for the syntax Obsidian
 * adds to Markdown, and the comment stripper. The HTML renderer and the raw
 * Markdown converter both lex with these, so they agree on what is syntax.
 */
export const OBSIDIAN_TOKENIZERS = [WIKILINK_TOKENIZER];

/** A lexer that knows Obsidian syntax; renders nothing. */
export const obsidianLexer = new Marked({ extensions: OBSIDIAN_TOKENIZERS });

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
