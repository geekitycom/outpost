import { readFile } from "node:fs/promises";
import { basename, extname, relative, sep } from "node:path";
import { Marked, marked, type Token, type Tokens } from "marked";
import type { EffectiveConfig } from "../domainConfig.js";
import { frontMatterString, splitFrontMatter } from "../frontMatter.js";
import type { ServeRequest } from "../serve.js";
import {
  calloutTitle,
  OBSIDIAN_TOKENIZERS,
  stripComments,
  trailingBlockId,
  type CalloutToken,
} from "./obsidian.js";
import { convertObsidianMarkdown } from "./rawMarkdown.js";
import { baseHtml } from "../bases/render.js";
import {
  blockEmbeds,
  pageScope,
  planEmbed,
  resolveIn,
  viewIn,
  type NoteScope,
  type VaultDisk,
} from "./embeds.js";
import { vaultIndex, type VaultIndex } from "../vault.js";
import { parseWikilink, slugify, type Wikilink } from "../wikilinks.js";
import {
  loadTemplateSource,
  MARKDOWN_FALLBACK,
  renderTemplate,
} from "./templates.js";

/**
 * Render a `.md` file to a full, self-contained HTML page `Response`
 * (`text/html`), per §3.3 / §5.2. Complexity (title extraction, templating)
 * lives behind this small interface so `serve.ts` just dispatches to it.
 *
 * Content negotiation, mirroring `.opml`: when the request asks for raw
 * Markdown (`Accept: text/markdown`, or `?format=md` / `?format=markdown`), the
 * source is returned as `text/markdown` instead of the rendered page: the file
 * without its `%%comments%%`, and with wikilinks turned into Markdown links
 * when `convertObsidianMarkdown` is on.
 *
 * `roots` are the resolution roots to search for a `_templates/markdown.eta`
 * override; the embedded fallback is used when none supply one. `root` is the
 * domain folder the file was found in: the vault its wikilinks resolve within.
 */
export async function renderMarkdown(
  filePath: string,
  config: EffectiveConfig,
  request: ServeRequest = {},
  roots: string[] = [],
  root?: string,
): Promise<Response> {
  // Comments are the author's private notes: no response ever carries them.
  const source = stripComments(await readFile(filePath, "utf8"));
  const vault: Vault | undefined =
    root === undefined
      ? undefined
      : {
          sourcePath: relative(root, filePath).split(sep).join("/"),
          index: () => vaultIndex(root, config),
          disk: { root, config },
        };

  if (wantsRawMarkdown(request)) {
    const body =
      config.convertObsidianMarkdown === true
        ? convertObsidianMarkdown(source, scopeOf(vault), request.origin ?? "")
        : source;
    return new Response(body, {
      status: 200,
      headers: { "content-type": "text/markdown; charset=utf-8" },
    });
  }

  // A per-domain siteTitle (§4) overrides the file-name fallback used when the
  // document has no title of its own.
  const fallbackTitle = config.siteTitle ?? basename(filePath, extname(filePath));
  const template = loadTemplateSource(roots, "markdown") ?? MARKDOWN_FALLBACK;
  const pageUrl =
    request.origin && request.path ? request.origin + request.path : undefined;
  const html = renderMarkdownPage(
    source,
    fallbackTitle,
    template,
    roots,
    basename(filePath),
    vault,
    pageUrl,
  );
  return new Response(html, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

/** `?format=` values that ask for the raw Markdown source. */
const RAW_FORMATS = new Set(["md", "markdown"]);

/**
 * True when the client asked for raw Markdown rather than rendered HTML:
 * `?format=md` or `?format=markdown`, or `text/markdown` in `Accept`.
 */
export function wantsRawMarkdown(request: ServeRequest): boolean {
  const format = request.format?.toLowerCase();
  if (format !== undefined && RAW_FORMATS.has(format)) return true;
  const accept = request.accept?.toLowerCase() ?? "";
  return accept.includes("text/markdown");
}

/**
 * Turn Markdown source into a complete HTML page string. Front matter is
 * not rendered; only the body is.
 *
 * The page `<title>` is the front matter's `title`, then the first `# H1`
 * heading's text, then `fallbackTitle` (`siteTitle`, else the file's base
 * name). Front matter `description` and `image` (or `cover`) feed the
 * page's description and Open Graph tags; `pageUrl`, the page's absolute
 * URL, is `og:url` and the base a relative image resolves against. The
 * rendered body is wrapped in the given `template` (the embedded fallback by
 * default), whose `<%= %>` escapes every text value. `roots`
 * let a shipped template's `layout(...)`/`include(...)` resolve across the
 * cascade; the embedded fallback ignores them.
 *
 * `fileName` is the served file's base name (e.g. `index.md`); it becomes the
 * relative `?format=md` href the page advertises via `<link rel="alternate">`,
 * so the link stays correct for an index served at a directory URL.
 *
 * `vault` lets `[[wikilinks]]` resolve to files; without it every link to
 * another page renders as unresolved.
 */
export function renderMarkdownPage(
  source: string,
  fallbackTitle: string,
  template: string = MARKDOWN_FALLBACK,
  roots: string[] = [],
  fileName: string = "",
  vault?: Vault,
  pageUrl?: string,
): string {
  const { body: markdown, data } = splitFrontMatter(source);
  const title = frontMatterString(data, "title") ?? extractTitle(markdown) ?? fallbackTitle;
  const description = frontMatterString(data, "description");
  const imageRef = frontMatterString(data, "image") ?? frontMatterString(data, "cover");
  const scope = scopeOf(vault);
  const image = imageUrl(imageRef, pageUrl, (target) => resolveIn(scope, target));
  const body = noteMarked(scope, new Set()).parse(markdown, { async: false });
  const markdownHref = fileName
    ? `${encodeURIComponent(fileName)}?format=md`
    : "?format=md";
  return renderTemplate(
    template,
    { title, body, markdownHref, description, image, url: pageUrl },
    roots,
  );
}

/**
 * The absolute `http(s)` URL of a front matter image: a URL, a path relative
 * to the page, or an Obsidian `[[wikilink]]` to a file in the vault.
 * `undefined` when it names nothing that can be made absolute.
 */
function imageUrl(
  ref: string | undefined,
  pageUrl: string | undefined,
  resolve: (target: string) => string | undefined,
): string | undefined {
  if (ref === undefined) return undefined;
  const link = parseWikilink(ref.replace(/^!/, ""))?.link;
  let href: string | undefined = ref;
  if (link !== undefined) {
    const path = resolve(link.target);
    href = path === undefined ? undefined : `/${path.split("/").map(encodeURIComponent).join("/")}`;
  }
  if (href === undefined) return undefined;
  try {
    const url = new URL(href, pageUrl);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** First `# H1` heading text, or `undefined` if the document has none. */
function extractTitle(source: string): string | undefined {
  for (const token of marked.lexer(source)) {
    if (token.type === "heading" && token.depth === 1) {
      return token.text.trim();
    }
  }
  return undefined;
}

/** Where a page sits in its vault, and the vault's index (built on demand). */
export interface Vault {
  /** The page's path relative to the vault root, POSIX separators. */
  sourcePath: string;
  index: () => VaultIndex;
  /** The folder to read embedded notes from; without it, embeds are links. */
  disk?: VaultDisk;
}

const NO_FILES: VaultIndex = { files: [], aliases: new Map() };

/** The page's {@link NoteScope}. Without a vault nothing resolves. */
function scopeOf(vault: Vault | undefined): NoteScope {
  return pageScope(vault?.sourcePath ?? "", vault?.index ?? (() => NO_FILES), vault?.disk);
}

/**
 * A Marked instance for one note of a page, the page itself or a note
 * embedded in it: element ids are unique in `usedIds`, which the page's
 * notes share; wikilinks render as links resolved from the note; block
 * embeds render the embedded content; and the rest of Obsidian's syntax
 * renders as HTML. The vault's file list is read only when the page has a
 * wikilink.
 *
 * A paragraph or list item that ends in a block id marker (` ^id`) gets the
 * HTML id `^id`, which `[[Note#^id]]` links to. Heading ids never hold `^`,
 * so the two cannot clash. A repeated id, from an embed, gets `-1`, `-2`.
 */
function noteMarked(scope: NoteScope, usedIds: Set<string>): Marked {
  const uniqueId = (base: string): string => {
    let id = base;
    for (let n = 1; usedIds.has(id); n++) id = `${base}-${n}`;
    usedIds.add(id);
    return id;
  };
  const blockIdAttribute = (tokens: readonly Token[] | undefined): string => {
    const id = trailingBlockId(tokens);
    return id === undefined ? "" : ` id="${escapeHtml(uniqueId(`^${id}`))}"`;
  };

  return new Marked({
    renderer: {
      heading({ tokens, depth }: Tokens.Heading) {
        const html = this.parser.parseInline(tokens);
        const text = this.parser.parseInline(tokens, this.parser.textRenderer);
        const slug = slugify(decodeEntities(text.replace(/<[^>]*>/g, "")));
        if (slug === "") return `<h${depth}>${html}</h${depth}>\n`;
        return `<h${depth} id="${escapeHtml(uniqueId(slug))}">${html}</h${depth}>\n`;
      },
      paragraph({ tokens }: Tokens.Paragraph) {
        const embeds = blockEmbeds(tokens);
        if (embeds) return embeds.map((link) => renderEmbed(link, scope, usedIds)).join("");
        return `<p${blockIdAttribute(tokens)}>${this.parser.parseInline(tokens)}</p>\n`;
      },
      listitem(item: Tokens.ListItem) {
        // A loose item's text is a paragraph, which carries the id itself.
        const text = item.tokens.find((t) => t.type === "text") as Tokens.Text | undefined;
        return `<li${blockIdAttribute(text?.tokens)}>${this.parser.parse(item.tokens)}</li>\n`;
      },
    },
    extensions: [
      ...OBSIDIAN_TOKENIZERS,
      {
        name: "wikilink",
        renderer: (token) => renderWikilink(token["link"] as Wikilink, scope),
      },
      {
        name: "highlight",
        renderer(token) {
          return `<mark>${this.parser.parseInline(token["tokens"] as Token[])}</mark>`;
        },
      },
      { name: "blockId", renderer: () => "" },
      {
        name: "callout",
        renderer(token) {
          const callout = token as CalloutToken;
          const kind = escapeHtml(callout.kind);
          const title = callout.title
            ? this.parser.parseInline(callout.titleTokens)
            : escapeHtml(calloutTitle(callout));
          const content = `<div class="callout-content">\n${this.parser.parse(callout.tokens)}</div>`;
          if (callout.fold === "") {
            return `<div class="callout" data-callout="${kind}"><div class="callout-title">${title}</div>${content}</div>\n`;
          }
          const open = callout.fold === "+" ? " open" : "";
          return `<details class="callout" data-callout="${kind}"${open}><summary class="callout-title">${title}</summary>${content}</details>\n`;
        },
      },
    ],
  });
}

/**
 * A block embed: the embedded note's content or base's views in a
 * `<div class="embed">` headed by a link to the source, or, when there is
 * nothing to embed, the link alone in a paragraph.
 */
function renderEmbed(link: Wikilink, scope: NoteScope, usedIds: Set<string>): string {
  const embed = planEmbed(link, scope, (query, name) =>
    "error" in query
      ? `<p class="base-error" role="alert">${escapeHtml(`Could not read ${name}: ${query.error}`)}</p>\n`
      : baseHtml(query.result, query.vault),
  );
  // An embed's target resolved, so its view is a link with an href.
  const view = viewIn(scope, link);
  if (embed === undefined || view.kind !== "link" || view.href === undefined) {
    return `<p>${renderWikilink(link, scope)}</p>\n`;
  }
  const content =
    embed.kind === "base"
      ? embed.output
      : noteMarked(embed.scope, usedIds).parse(embed.markdown, { async: false });
  const href = escapeHtml(view.href);
  return (
    `<div class="embed" data-embed-src="${href}">\n` +
    `<div class="embed-title"><a class="wikilink" href="${href}">${escapeHtml(view.text)}</a></div>\n` +
    `${content}</div>\n`
  );
}

function renderWikilink(link: Wikilink, scope: NoteScope): string {
  const view = viewIn(scope, link);
  if (view.kind === "image") {
    const alt = escapeHtml(view.alt);
    if (view.src === undefined) return `<span class="wikilink unresolved">${alt}</span>`;
    const size =
      (view.width ? ` width="${view.width}"` : "") +
      (view.height ? ` height="${view.height}"` : "");
    return `<img class="wikilink" src="${escapeHtml(view.src)}" alt="${alt}"${size}>`;
  }
  const text = escapeHtml(view.text);
  if (view.href === undefined) return `<span class="wikilink unresolved">${text}</span>`;
  return `<a class="wikilink" href="${escapeHtml(view.href)}">${text}</a>`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Undo {@link escapeHtml}, so a heading's id comes from its visible text. */
function decodeEntities(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}
