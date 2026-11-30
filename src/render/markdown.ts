import { readFile } from "node:fs/promises";
import { basename, extname, relative, sep } from "node:path";
import { Marked, marked, type Tokens } from "marked";
import type { EffectiveConfig } from "../domainConfig.js";
import { splitFrontMatter } from "../frontMatter.js";
import type { ServeRequest } from "../serve.js";
import { vaultFiles } from "../vault.js";
import {
  parseWikilink,
  resolveWikilink,
  slugify,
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
 * untouched source is returned as `text/markdown` instead of the rendered page.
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
  const source = await readFile(filePath, "utf8");

  if (wantsRawMarkdown(request)) {
    return new Response(source, {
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
    root === undefined
      ? undefined
      : {
          sourcePath: relative(root, filePath).split(sep).join("/"),
          files: () => vaultFiles(root, config),
        },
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

const IMAGE_EXTENSIONS = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".avif", ".bmp",
]);

/**
 * A Marked instance for one page: headings get unique ids, and wikilinks
 * render as links into `vault`. Per page because heading ids dedupe within it.
 * The vault's file list is read only when the page has a wikilink.
 */
function pageMarked(vault: Vault | undefined): Marked {
  const usedIds = new Set<string>();
  let files: readonly string[] | undefined;
  const resolve = (target: string) => {
    files ??= vault?.files() ?? [];
    return resolveWikilink(target, vault?.sourcePath ?? "", files);
  };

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
    },
    extensions: [
      {
        name: "wikilink",
        level: "inline",
        start: (src: string) => {
          const i = src.indexOf("[[");
          if (i < 0) return undefined;
          return i > 0 && src[i - 1] === "!" ? i - 1 : i;
        },
        tokenizer: (src: string) => {
          const parsed = parseWikilink(src);
          if (!parsed) return undefined;
          return { type: "wikilink", raw: parsed.raw, link: parsed.link };
        },
        renderer: (token) => renderWikilink(token["link"] as Wikilink, resolve),
      },
    ],
  });
}

function renderWikilink(
  link: Wikilink,
  resolve: (target: string) => string | undefined,
): string {
  const heading = link.headings.at(-1);
  const fragment = heading === undefined ? "" : slugify(heading);
  const hash = fragment === "" ? "" : `#${encodeURIComponent(fragment)}`;
  const shown = [link.target.replace(/\.md$/i, ""), ...link.headings]
    .filter((part) => part !== "")
    .join(" > ");

  if (link.target === "") {
    const text = escapeHtml(link.alias ?? shown);
    return `<a class="wikilink" href="${hash || "#"}">${text}</a>`;
  }

  const path = resolve(link.target);
  const href =
    path === undefined
      ? undefined
      : `/${path.split("/").map(encodeURIComponent).join("/")}`;

  if (link.embed && IMAGE_EXTENSIONS.has(extname(link.target).toLowerCase())) {
    const { alt, width, height } = imageAlias(link.alias);
    const altText = escapeHtml(alt ?? link.target);
    if (href === undefined) {
      return `<span class="wikilink unresolved">${altText}</span>`;
    }
    const size =
      (width ? ` width="${width}"` : "") + (height ? ` height="${height}"` : "");
    return `<img class="wikilink" src="${escapeHtml(href)}" alt="${altText}"${size}>`;
  }

  // Embedded notes and other files render as a plain link: no transclusion.
  const text = escapeHtml(link.alias ?? shown);
  if (href === undefined) {
    return `<span class="wikilink unresolved">${text}</span>`;
  }
  return `<a class="wikilink" href="${escapeHtml(href + hash)}">${text}</a>`;
}

/** Split an image embed's `alt|300x200` alias into alt text and size. */
function imageAlias(alias: string | undefined): {
  alt: string | undefined;
  width: string | undefined;
  height: string | undefined;
} {
  const parts = alias === undefined ? [] : alias.split("|");
  const size = /^(\d+)(?:x(\d+))?$/.exec(parts.at(-1)?.trim() ?? "");
  if (size) parts.pop();
  const alt = parts.join("|").trim();
  return { alt: alt === "" ? undefined : alt, width: size?.[1], height: size?.[2] };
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
