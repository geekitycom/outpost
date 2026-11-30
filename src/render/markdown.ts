import { readFile } from "node:fs/promises";
import { basename, extname, relative, sep } from "node:path";
import { Marked, marked, type Token, type Tokens } from "marked";
import type { EffectiveConfig } from "../domainConfig.js";
import { splitFrontMatter } from "../frontMatter.js";
import type { ServeRequest } from "../serve.js";
import {
  calloutTitle,
  OBSIDIAN_TOKENIZERS,
  stripComments,
  trailingBlockId,
  type CalloutToken,
} from "./obsidian.js";
import { convertObsidianMarkdown } from "./rawMarkdown.js";
import { vaultFiles } from "../vault.js";
import {
  resolveWikilink,
  slugify,
  viewWikilink,
  type Wikilink,
} from "../wikilinks.js";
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
          files: () => vaultFiles(root, config),
        };

  if (wantsRawMarkdown(request)) {
    const body =
      config.convertObsidianMarkdown === true
        ? convertObsidianMarkdown(source, vaultResolver(vault), request.origin ?? "")
        : source;
    return new Response(body, {
      status: 200,
      headers: { "content-type": "text/markdown; charset=utf-8" },
    });
  }

  // A per-domain siteTitle (§4) overrides the file-name fallback used when the
  // document has no `# H1` of its own.
  const fallbackTitle = config.siteTitle ?? basename(filePath, extname(filePath));
  const template = loadTemplateSource(roots, "markdown") ?? MARKDOWN_FALLBACK;
  const html = renderMarkdownPage(
    source,
    fallbackTitle,
    template,
    roots,
    basename(filePath),
    vault,
  );
  return new Response(html, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

/** `?format=` values that ask for the raw Markdown source. */
const RAW_FORMATS = new Set(["md", "markdown"]);

/** True when the client asked for the raw Markdown rather than rendered HTML. */
function wantsRawMarkdown(request: ServeRequest): boolean {
  const format = request.format?.toLowerCase();
  if (format !== undefined && RAW_FORMATS.has(format)) return true;
  const accept = request.accept?.toLowerCase() ?? "";
  return accept.includes("text/markdown");
}

/**
 * Turn Markdown source into a complete HTML page string. Front matter is
 * dropped; only the body renders.
 *
 * The page `<title>` is the first `# H1` heading's text, falling back to
 * `fallbackTitle` (the file's base name) when there is no H1 — mirroring the
 * legacy behavior. The rendered body is wrapped in the given `template` (the
 * embedded fallback by default), whose `<%= %>` escapes the raw title. `roots`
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
): string {
  const { body: markdown } = splitFrontMatter(source);
  const title = extractTitle(markdown) ?? fallbackTitle;
  const body = pageMarked(vault).parse(markdown, { async: false });
  const markdownHref = fileName
    ? `${encodeURIComponent(fileName)}?format=md`
    : "?format=md";
  return renderTemplate(template, { title, body, markdownHref }, roots);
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

/** Where a page sits in its vault, and the vault's files (listed on demand). */
export interface Vault {
  /** The page's path relative to the vault root, POSIX separators. */
  sourcePath: string;
  files: () => readonly string[];
}

/**
 * Resolve a page's wikilink targets within `vault`, which lists its files
 * only on the first call. Without a vault nothing resolves.
 */
function vaultResolver(vault: Vault | undefined): (target: string) => string | undefined {
  let files: readonly string[] | undefined;
  return (target) => {
    files ??= vault?.files() ?? [];
    return resolveWikilink(target, vault?.sourcePath ?? "", files);
  };
}

/**
 * A Marked instance for one page: headings get unique ids, wikilinks render
 * as links into `vault`, and the rest of Obsidian's syntax renders as HTML.
 * Per page because heading ids dedupe within it. The vault's file list is
 * read only when the page has a wikilink.
 *
 * A paragraph or list item that ends in a block id marker (` ^id`) gets the
 * HTML id `^id`, which `[[Note#^id]]` links to. Heading ids never hold `^`,
 * so the two cannot clash.
 */
function pageMarked(vault: Vault | undefined): Marked {
  const usedIds = new Set<string>();
  const resolve = vaultResolver(vault);

  return new Marked({
    renderer: {
      heading({ tokens, depth }: Tokens.Heading) {
        const html = this.parser.parseInline(tokens);
        const text = this.parser.parseInline(tokens, this.parser.textRenderer);
        const slug = slugify(decodeEntities(text.replace(/<[^>]*>/g, "")));
        if (slug === "") return `<h${depth}>${html}</h${depth}>\n`;
        let id = slug;
        for (let n = 1; usedIds.has(id); n++) id = `${slug}-${n}`;
        usedIds.add(id);
        return `<h${depth} id="${escapeHtml(id)}">${html}</h${depth}>\n`;
      },
      paragraph({ tokens }: Tokens.Paragraph) {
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
        renderer: (token) => renderWikilink(token["link"] as Wikilink, resolve),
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

function renderWikilink(
  link: Wikilink,
  resolve: (target: string) => string | undefined,
): string {
  const view = viewWikilink(link, resolve);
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

/** ` id="^x"` when `tokens` end with the block id marker `^x`, else nothing. */
function blockIdAttribute(tokens: readonly Token[] | undefined): string {
  const id = trailingBlockId(tokens);
  return id === undefined ? "" : ` id="^${escapeHtml(id)}"`;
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
