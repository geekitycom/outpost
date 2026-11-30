import { baseViewsMarkdown } from "../bases/render.js";
import { splitFrontMatter } from "../frontMatter.js";
import type { Wikilink, WikilinkView } from "../wikilinks.js";
import { blockEmbeds, planEmbed, viewIn, type NoteScope } from "./embeds.js";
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
 * - a top-level paragraph of only note or base embeds becomes the embedded
 *   Markdown, itself converted, with links resolved from the embedded note;
 * - any other wikilink becomes a Markdown link or image;
 * - `==text==` becomes `**text**`;
 * - a callout's `[!type] Title` line becomes `**Title**`, leaving a plain
 *   blockquote;
 * - a block id marker (` ^id`) is removed.
 *
 * Syntax is found with the tokenizers the HTML renderer uses, so front
 * matter, code spans, and code blocks stay literal. `scope` is the note's
 * place in the vault; `origin` (`https://host`) makes site paths absolute.
 */
export function convertObsidianMarkdown(
  source: string,
  scope: NoteScope,
  origin: string,
): string {
  const { body } = splitFrontMatter(source);
  return source.slice(0, source.length - body.length) + convertBody(body, scope, origin);
}

function convertBody(body: string, scope: NoteScope, origin: string): string {
  const edits: Edit[] = [];
  // The end of the last block embed: tokens inside it are already replaced.
  let replaced = 0;
  for (const placed of placeTokens(body, obsidianLexer)) {
    if (placed.start < replaced) continue;
    const { token, start, end, depth } = placed;
    // Only a top-level paragraph: embedded lines could not carry a container's `>` or indent.
    const embeds = depth === 0 && token.type === "paragraph" ? blockEmbeds(token.tokens) : undefined;
    if (embeds) {
      const text = embeds.map((link) => transclude(link, scope, origin)).join("\n\n");
      edits.push({ start, end: start + body.slice(start, end).trimEnd().length, text });
      replaced = end;
      continue;
    }
    edits.push(...editsFor(placed, body, scope, origin));
  }
  edits.sort((a, b) => a.start - b.start || a.end - b.end);
  let out = "";
  let cursor = 0;
  for (const edit of edits) {
    out += body.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  return out + body.slice(cursor);
}

/** A block embed as Markdown: the embedded content, else a link. */
function transclude(link: Wikilink, scope: NoteScope, origin: string): string {
  const embed = planEmbed(link, scope, (query, name) =>
    "error" in query
      ? `*${escapeText(`Could not read ${name}: ${query.error}`)}*`
      : baseViewsMarkdown(query.result, query.vault, origin).trim(),
  );
  if (embed === undefined) return toMarkdown(viewIn(scope, link), origin);
  if (embed.kind === "base") return embed.output;
  return convertBody(embed.markdown, embed.scope, origin).trim();
}

function editsFor(
  { token, start, end }: PlacedToken,
  body: string,
  scope: NoteScope,
  origin: string,
): Edit[] {
  switch (token.type) {
    case "wikilink": {
      const view = viewIn(scope, token["link"] as Wikilink);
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
