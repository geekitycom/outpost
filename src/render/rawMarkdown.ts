import { splitFrontMatter } from "../frontMatter.js";
import { viewWikilink, type Wikilink, type WikilinkView } from "../wikilinks.js";
import { calloutTitle, obsidianLexer, type CalloutToken } from "./obsidian.js";
import { placeTokens, type PlacedToken } from "./sourceMap.js";

/** Replace `body[start, end)` with `text`. */
interface Edit {
  start: number;
  end: number;
  text: string;
}

/**
 * Rewrite Obsidian syntax in a Markdown source as standard Markdown, leaving
 * every other byte as it was:
 *
 * - a wikilink becomes a Markdown link or image;
 * - `==text==` becomes `**text**`;
 * - a callout's `[!type] Title` line becomes `**Title**`, leaving a plain
 *   blockquote;
 * - a block id marker (` ^id`) is removed.
 *
 * Syntax is found with the tokenizers the HTML renderer uses, so front
 * matter, code spans, and code blocks stay literal. `resolve` maps a target
 * to a vault-relative path; `origin` (`https://host`) makes site paths
 * absolute.
 */
export function convertObsidianMarkdown(
  source: string,
  resolve: (target: string) => string | undefined,
  origin: string,
): string {
  const { body } = splitFrontMatter(source);
  const edits = placeTokens(body, obsidianLexer)
    .flatMap((placed) => editsFor(placed, body, resolve, origin))
    .sort((a, b) => a.start - b.start || a.end - b.end);
  let out = source.slice(0, source.length - body.length);
  let cursor = 0;
  for (const edit of edits) {
    out += body.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  return out + body.slice(cursor);
}

function editsFor(
  { token, start, end }: PlacedToken,
  body: string,
  resolve: (target: string) => string | undefined,
  origin: string,
): Edit[] {
  switch (token.type) {
    case "wikilink": {
      const view = viewWikilink(token["link"] as Wikilink, resolve);
      return [{ start, end, text: toMarkdown(view, origin) }];
    }
    case "highlight":
      return [
        { start, end: start + 2, text: "**" },
        { start: end - 2, end, text: "**" },
      ];
    case "blockId":
      return [{ start, end, text: "" }];
    case "callout":
      return calloutEdits(token as CalloutToken, body, start);
    default:
      return [];
  }
}

/**
 * Turn a callout's `[!type]+ Title` line into `**Title**`. The title's own
 * Markdown is kept between the new `**`, so links in it are still converted.
 */
function calloutEdits(token: CalloutToken, body: string, from: number): Edit[] {
  const at = body.indexOf(token.header, from);
  if (at < 0) return [];
  const headerEnd = at + token.header.length;
  if (token.title === "") {
    return [{ start: at, end: headerEnd, text: `**${escapeText(calloutTitle(token))}**` }];
  }
  const titleStart = at + token.header.indexOf(token.title, token.header.indexOf("]") + 1);
  const titleEnd = titleStart + token.title.length;
  return [
    { start: at, end: titleStart, text: "**" },
    { start: titleEnd, end: titleEnd, text: "**" },
  ];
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
export function absolute(url: string, origin: string): string {
  const full = url.startsWith("/") ? origin + url : url;
  return full.replace(/\(/g, "%28").replace(/\)/g, "%29");
}

/** Backslash-escape the characters that would start Markdown syntax. */
export function escapeText(text: string): string {
  return text.replace(/[\\`*_[\]<>|]/g, "\\$&");
}
