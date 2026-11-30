import type { Marked, Token, Tokens } from "marked";

/** A token and where it sits in the lexed text: `[start, end)` offsets. */
export interface PlacedToken {
  token: Token;
  start: number;
  end: number;
  /** How many tokens contain this one: 0 for a top-level block. */
  depth: number;
}

/**
 * Lex `text` with `lexer` and return every token whose source could be found,
 * nested ones included, in document order, with offsets into `text` as given.
 *
 * Marked lexes with CRLF and CR turned into LF; offsets are mapped back, so
 * they are valid in `text` whatever its line endings. A token is found by
 * locating its `raw` in order. Container tokens hold children whose `raw` lost
 * the container's markup (a blockquote's `>`, a list item's indent), so a
 * child is also tried with any run of spaces, tabs, and `>` between its lines.
 * When a token is still not found, its children are searched in its place.
 */
export function placeTokens(text: string, lexer: Marked): PlacedToken[] {
  const normalized = text.replace(/\r\n|\r/g, "\n");
  const removedAt: number[] = [];
  for (let i = text.indexOf("\r\n"); i >= 0; i = text.indexOf("\r\n", i + 2)) {
    removedAt.push(i - removedAt.length);
  }
  const toSource = (offset: number) =>
    offset + removedAt.filter((at) => at < offset).length;

  const placed: PlacedToken[] = [];
  collect(lexer.lexer(normalized), normalized, 0, normalized.length, 0, placed);
  return placed.map((p) => ({ ...p, start: toSource(p.start), end: toSource(p.end) }));
}

function collect(
  tokens: readonly Token[],
  src: string,
  from: number,
  limit: number,
  depth: number,
  out: PlacedToken[],
): void {
  let cursor = from;
  for (const token of tokens) {
    const { at, length } = locate(token.raw, src, cursor, limit);
    const found = at >= 0;
    if (found) out.push({ token, start: at, end: at + length, depth });
    const start = found ? at : cursor;
    const end = found ? at + length : limit;
    collect(childTokens(token), src, start, end, depth + 1, out);
    if (found) cursor = end;
  }
}

/**
 * Where `raw` next occurs in `src` between `cursor` and `limit`, or `at: -1`.
 * A table cell's tokens arrive with `\|` unescaped to `|`, so that spelling
 * is tried too, and a multi-line `raw` may have container markup between lines.
 */
function locate(
  raw: string,
  src: string,
  cursor: number,
  limit: number,
): { at: number; length: number } {
  if (raw === "") return { at: -1, length: 0 };
  for (const text of new Set([raw, raw.replaceAll("|", "\\|")])) {
    const at = src.indexOf(text, cursor);
    if (at >= 0 && at + text.length <= limit) return { at, length: text.length };
  }
  if (!raw.includes("\n")) return { at: -1, length: 0 };
  const pattern = new RegExp(
    raw.split("\n").map(escapeRegExp).join("\\n[ \\t>]*"),
    "g",
  );
  pattern.lastIndex = cursor;
  const m = pattern.exec(src);
  if (m && m.index + m[0].length <= limit) return { at: m.index, length: m[0].length };
  return { at: -1, length: 0 };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The tokens nested in `token`, in source order. A callout's `titleTokens`
 * (its first line) come before its content.
 */
function childTokens(token: Token): Token[] {
  if (token.type === "list") return (token as Tokens.List).items;
  if (token.type === "table") {
    const { header, rows } = token as Tokens.Table;
    return [...header, ...rows.flat()].flatMap((cell) => cell.tokens);
  }
  const title = (token as { titleTokens?: Token[] }).titleTokens ?? [];
  const own = "tokens" in token && Array.isArray(token.tokens) ? token.tokens : [];
  return [...title, ...own];
}
