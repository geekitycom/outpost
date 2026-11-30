/*
 * Obsidian embeds (transclusion): `![[Note]]`, `![[Note#Heading]]`,
 * `![[Note#^block]]`, `![[x.base]]`, and `![[x.base#View]]`. This module
 * decides what an embed shows; the HTML renderer and the raw Markdown
 * converter each draw it, so both agree on what is embedded and when an embed
 * falls back to a link.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Token, Tokens } from "marked";
import { BaseSyntaxError } from "../bases/base.js";
import { readNote } from "../bases/notes.js";
import type { BaseResult } from "../bases/query.js";
import { queryBase, type Vault as BaseVault } from "../bases/render.js";
import type { EffectiveConfig } from "../domainConfig.js";
import { splitFrontMatter } from "../frontMatter.js";
import { effectiveExtension } from "../mime.js";
import type { VaultIndex } from "../vault.js";
import {
  isImageEmbed,
  resolveWikilink,
  slugify,
  viewWikilink,
  type Wikilink,
  type WikilinkView,
} from "../wikilinks.js";
import { obsidianLexer, stripComments, trailingBlockId } from "./obsidian.js";

/** How many embeds deep content can nest; a deeper embed is a link. */
export const MAX_EMBED_DEPTH = 4;

/** Bytes of embedded content one page may carry; past it, embeds are links. */
export const MAX_EMBED_BYTES = 1024 * 1024;

/** The domain folder a vault lives in, so embeds can read its files. */
export interface VaultDisk {
  root: string;
  config: EffectiveConfig;
}

/**
 * A note being rendered, the page itself or a note embedded in it: where its
 * links resolve from, and the page-wide state its embeds share.
 */
export interface NoteScope {
  /** Vault paths from the page to this note; the last is this note. */
  chain: readonly string[];
  index: () => VaultIndex;
  /** `undefined` when there is no folder to read: every embed is a link. */
  disk: VaultDisk | undefined;
  /** Embedded bytes the page may still carry, shared by every nested embed. */
  budget: { remaining: number };
}

/**
 * The scope of the page at vault path `path`, with a fresh byte budget. The
 * index is read on first use only, so a page without links never lists the
 * vault.
 */
export function pageScope(
  path: string,
  index: () => VaultIndex,
  disk: VaultDisk | undefined,
): NoteScope {
  let cached: VaultIndex | undefined;
  return {
    chain: [path],
    index: () => (cached ??= index()),
    disk,
    budget: { remaining: MAX_EMBED_BYTES },
  };
}

/** Resolve a wikilink target written in the scope's note. */
export function resolveIn(scope: NoteScope, target: string): string | undefined {
  const { files, aliases } = scope.index();
  return resolveWikilink(target, scope.chain.at(-1) ?? "", files, aliases);
}

/** A vault path as a site URL path, each segment percent-encoded. */
export function sitePath(path: string): string {
  return `/${path.split("/").map(encodeURIComponent).join("/")}`;
}

/**
 * {@link viewWikilink} for a link written in `scope`'s note. In an embedded
 * note, a same-note link (`[[#Heading]]`) points at that note's own page,
 * not at the page that embeds it.
 */
export function viewIn(scope: NoteScope, link: Wikilink): WikilinkView {
  const view = viewWikilink(link, (target) => resolveIn(scope, target));
  if (link.target !== "" || scope.chain.length === 1 || view.kind !== "link") return view;
  const self = sitePath(scope.chain.at(-1) ?? "");
  return { ...view, href: view.href === "#" ? self : self + (view.href ?? "") };
}

/** A base embed's query: its views, or why the base could not be read. */
export type BaseQuery = { result: BaseResult; vault: BaseVault } | { error: string };

/** What an embed shows. */
export type Embed =
  | {
      kind: "note";
      /** The embedded Markdown: the note, its heading section, or its block. */
      markdown: string;
      /** The embedded note's scope, for its own links and embeds. */
      scope: NoteScope;
    }
  | {
      kind: "base";
      /** The base's views, or its error, as the caller's `drawBase` drew them. */
      output: string;
    };

/**
 * The wikilinks of a paragraph that holds only embeds (and the whitespace
 * between them), which render as block embeds. `undefined` for any other
 * paragraph, including one with an image embed, which stays an image.
 */
export function blockEmbeds(tokens: readonly Token[] | undefined): Wikilink[] | undefined {
  const links: Wikilink[] = [];
  for (const token of tokens ?? []) {
    if (token.type === "wikilink") {
      const link = token["link"] as Wikilink;
      if (!link.embed || isImageEmbed(link)) return undefined;
      links.push(link);
    } else if (token.type !== "br" && !(token.type === "text" && token.raw.trim() === "")) {
      return undefined;
    }
  }
  return links.length > 0 ? links : undefined;
}

/**
 * What the block embed `link`, written in `scope`'s note, shows, or
 * `undefined` when it renders as a link: its target is not a public note or
 * base, it would embed a note already being embedded or nest deeper than
 * {@link MAX_EMBED_DEPTH}, its heading, block, or view is not found, or the
 * page's {@link MAX_EMBED_BYTES} are spent. `drawBase` draws a base (file
 * name `name`) in the output format; what it draws counts against the bytes.
 */
export function planEmbed(
  link: Wikilink,
  scope: NoteScope,
  drawBase: (query: BaseQuery, name: string) => string,
): Embed | undefined {
  const { disk, chain } = scope;
  if (disk === undefined || link.target === "" || chain.length > MAX_EMBED_DEPTH) return undefined;
  const path = resolveIn(scope, link.target);
  if (path === undefined || chain.includes(path)) return undefined;
  const ext = effectiveExtension(path, disk.config);
  if (ext !== ".md" && ext !== ".base") return undefined;
  let text: string;
  try {
    text = readFileSync(join(disk.root, ...path.split("/")), "utf8");
  } catch {
    return undefined;
  }

  if (ext === ".base") {
    const query = runBase(text, disk, chain.at(-1) ?? "", link.headings.at(-1));
    if (query === undefined) return undefined;
    const output = drawBase(query, path.slice(path.lastIndexOf("/") + 1));
    return charge(scope, output) ? { kind: "base", output } : undefined;
  }

  const markdown = selectSection(splitFrontMatter(stripComments(text)).body, link);
  if (markdown === undefined || !charge(scope, markdown)) return undefined;
  return { kind: "note", markdown, scope: { ...scope, chain: [...chain, path] } };
}

function charge(scope: NoteScope, content: string): boolean {
  const bytes = Buffer.byteLength(content);
  if (bytes > scope.budget.remaining) return false;
  scope.budget.remaining -= bytes;
  return true;
}

/**
 * Run a base with `this` set to the embedding note at `thisPath`. With
 * `view`, keep only the view of that name (exact, else ignoring case);
 * `undefined` when there is none.
 */
function runBase(
  source: string,
  disk: VaultDisk,
  thisPath: string,
  view: string | undefined,
): BaseQuery | undefined {
  const thisNote = readNote(disk.root, thisPath, disk.config);
  if (thisNote === undefined) return { error: "the embedding note could not be read" };
  let query;
  try {
    query = queryBase(source, disk.root, disk.config, thisNote);
  } catch (error) {
    if (!(error instanceof BaseSyntaxError)) throw error;
    return { error: error.message };
  }
  if (view === undefined) return query;
  const { views } = query.result;
  const chosen =
    views.find((v) => v.name === view) ??
    views.find((v) => v.name.toLowerCase() === view.toLowerCase());
  if (chosen === undefined) return undefined;
  return { ...query, result: { ...query.result, views: [chosen] } };
}

/**
 * The part of a note's body that `link` embeds: the whole body; for
 * `#Heading`, that heading and everything up to the next heading of the same
 * or a higher level; for `#^id`, the paragraph or list item (with its nested
 * items) that ends in `^id`. `undefined` when the heading or block is not
 * found. Headings match by {@link slugify}, as `#Heading` links do.
 */
export function selectSection(body: string, link: Wikilink): string | undefined {
  const heading = link.headings.at(-1);
  if (link.block === undefined && heading === undefined) return body;
  const tokens = obsidianLexer.lexer(body.replace(/\r\n?/g, "\n"));
  if (link.block !== undefined) return findBlock(tokens, link.block);

  const slug = slugify(heading ?? "");
  const isHeading = (t: Token): t is Tokens.Heading => t.type === "heading";
  const start = tokens.findIndex((t) => isHeading(t) && slugify(t.text) === slug);
  if (start < 0) return undefined;
  const { depth } = tokens[start] as Tokens.Heading;
  const next = tokens.findIndex((t, i) => i > start && isHeading(t) && t.depth <= depth);
  return tokens
    .slice(start, next < 0 ? undefined : next)
    .map((t) => t.raw)
    .join("");
}

/** The source of the paragraph or list item whose text ends in `^id`. */
function findBlock(tokens: readonly Token[], id: string): string | undefined {
  for (const token of tokens) {
    if (token.type === "paragraph" && trailingBlockId(token.tokens) === id) return token.raw;
    if (token.type === "list") {
      for (const item of (token as Tokens.List).items) {
        // A tight item's text is a `text` token, a loose one's a paragraph.
        const text = item.tokens.find((t) => t.type === "text" || t.type === "paragraph");
        if (trailingBlockId((text as Tokens.Text | undefined)?.tokens) === id) return item.raw;
        const found = findBlock(item.tokens, id);
        if (found !== undefined) return found;
      }
    } else if (token.type === "blockquote" || token.type === "callout") {
      const found = findBlock((token as { tokens: Token[] }).tokens, id);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}
