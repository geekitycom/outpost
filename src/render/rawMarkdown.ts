import { splitFrontMatter } from "../frontMatter.js";
import { viewWikilink, type Wikilink, type WikilinkView } from "../wikilinks.js";
import { obsidianLexer } from "./obsidian.js";
import { placeTokens } from "./sourceMap.js";

/**
 * Replace each wikilink in a Markdown source with a standard Markdown link or
 * image, leaving every other byte as it was. Links are found with the same
 * tokenizers the HTML renderer uses, so front matter, code spans, and code
 * blocks stay literal. `resolve` maps a target to a vault-relative path;
 * `origin` (`https://host`) makes site paths absolute.
 */
export function convertWikilinks(
  source: string,
  resolve: (target: string) => string | undefined,
  origin: string,
): string {
  const { body } = splitFrontMatter(source);
  const head = source.slice(0, source.length - body.length);
  let out = head;
  let cursor = 0;
  for (const { token, start, end } of placeTokens(body, obsidianLexer)) {
    if (token.type !== "wikilink") continue;
    const view = viewWikilink(token["link"] as Wikilink, resolve);
    out += body.slice(cursor, start) + toMarkdown(view, origin);
    cursor = end;
  }
  return out + body.slice(cursor);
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
