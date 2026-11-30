/**
 * Serve a `.base` file: run it over the vault it was found in, then render
 * the views as an HTML page or, on request, as raw Markdown.
 *
 * A note embeds a base (`![[x.base]]`) through the same engine:
 * `render/embeds.ts` runs {@link queryBase} with `this` set to the embedding
 * note, as Obsidian sets it, and shows {@link baseHtml} or
 * {@link baseViewsMarkdown}.
 */
import { readFile } from "node:fs/promises";
import { basename, extname, relative, sep } from "node:path";
import type { EffectiveConfig } from "../domainConfig.js";
import type { ServeRequest } from "../serve.js";
import { vaultIndex, type VaultIndex } from "../vault.js";
import { isImagePath, parseWikilink, resolveWikilink } from "../wikilinks.js";
import { BASE_FALLBACK, escapeHtml, loadTemplateSource, renderTemplate } from "../render/templates.js";
import { BaseSyntaxError, parseBase, type CardsLayout, type ListLayout } from "./base.js";
import { display, FileRef, isoDate, Link, ThisRef, type Value } from "./evaluate.js";
import { readNote, vaultNotes, type Note } from "./notes.js";
import { runBase, type BaseResult, type Column, type Row, type ViewResult } from "./query.js";

/** What a rendered base links into: the vault's notes and files. */
export interface Vault {
  resolve: (target: string, from: Note) => Note | undefined;
}

/** Files by their last path segment, case- and normalization-insensitive. */
const byNameCache = new WeakMap<readonly string[], Map<string, string[]>>();

function filesByName(files: readonly string[]): Map<string, string[]> {
  let index = byNameCache.get(files);
  if (index === undefined) {
    index = new Map();
    for (const path of files) {
      const name = path.slice(path.lastIndexOf("/") + 1).normalize("NFC").toLowerCase();
      index.set(name, [...(index.get(name) ?? []), path]);
    }
    byNameCache.set(files, index);
  }
  return index;
}

/**
 * Resolve as {@link resolveWikilink} does. A bare name that exactly one file
 * carries (as written or with `.md`) can only resolve to that file, so it
 * skips the full scan, which a table of a few thousand links would repeat.
 */
function resolvePath(target: string, from: string, vault: VaultIndex): string | undefined {
  const t = target.trim().normalize("NFC").toLowerCase();
  if (t !== "" && !t.includes("/") && !t.startsWith(".")) {
    const index = filesByName(vault.files);
    const hits = [...(index.get(t) ?? []), ...(index.get(`${t}.md`) ?? [])];
    if (hits.length === 1) return hits[0];
  }
  return resolveWikilink(target, from, vault.files, vault.aliases);
}

function openVault(root: string, config: EffectiveConfig, notes: readonly Note[]): Vault {
  const byPath = new Map(notes.map((note) => [note.path, note]));
  return {
    resolve: (target, from) => {
      const path = resolvePath(target, from.path, vaultIndex(root, config));
      if (path === undefined) return undefined;
      let note = byPath.get(path);
      if (note === undefined) {
        note = readNote(root, path, config);
        if (note) byPath.set(path, note);
      }
      return note;
    },
  };
}

/**
 * Parse `source` and run it over the public notes of the vault at `root`,
 * with `thisNote` as `this`. Throws {@link BaseSyntaxError} for a malformed
 * base.
 */
export function queryBase(
  source: string,
  root: string,
  config: EffectiveConfig,
  thisNote: Note,
  now?: Date,
): { result: BaseResult; vault: Vault } {
  const base = parseBase(source);
  const notes = vaultNotes(root, config);
  const vault = openVault(root, config, notes);
  return { result: runBase(base, { notes, thisNote, resolve: vault.resolve, now }), vault };
}

/** `?format=` values that ask for Markdown instead of the HTML page. */
const RAW_FORMATS = new Set(["md", "markdown"]);

function wantsMarkdown(request: ServeRequest): boolean {
  const format = request.format?.toLowerCase();
  if (format !== undefined && RAW_FORMATS.has(format)) return true;
  return (request.accept?.toLowerCase() ?? "").includes("text/markdown");
}

/**
 * Render the `.base` at `filePath`, found in the domain folder `root`. `this`
 * is the base file itself. The page title is `siteTitle`, else the file name
 * without its extension, as for a Markdown note without an H1.
 */
export async function renderBase(
  filePath: string,
  config: EffectiveConfig,
  request: ServeRequest,
  roots: string[],
  root: string,
): Promise<Response> {
  const source = await readFile(filePath, "utf8");
  const title = config.siteTitle ?? basename(filePath, extname(filePath));
  const raw = wantsMarkdown(request);
  const thisPath = relative(root, filePath).split(sep).join("/");
  const thisNote = readNote(root, thisPath, config);

  let rendered: { result: BaseResult; vault: Vault } | undefined;
  let failure: string | undefined;
  try {
    if (thisNote === undefined) throw new BaseSyntaxError("the file could not be read");
    rendered = queryBase(source, root, config, thisNote);
  } catch (error) {
    if (!(error instanceof BaseSyntaxError)) throw error;
    failure = `Could not read ${basename(filePath)}: ${error.message}`;
  }

  if (raw) {
    if (failure !== undefined) {
      return new Response(`500 Internal Server Error: ${failure}\n`, {
        status: 500,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }
    const markdown = baseMarkdown(title, rendered!.result, rendered!.vault, request.origin ?? "");
    return new Response(markdown, {
      status: 200,
      headers: { "content-type": "text/markdown; charset=utf-8" },
    });
  }

  const body =
    failure === undefined
      ? baseHtml(rendered!.result, rendered!.vault)
      : `<p class="base-error" role="alert">${escapeHtml(failure)}</p>\n`;
  const template = loadTemplateSource(roots, "base") ?? BASE_FALLBACK;
  const markdownHref = `${encodeURIComponent(basename(filePath))}?format=md`;
  const html = renderTemplate(template, { title, body, markdownHref }, roots);
  return new Response(html, {
    status: failure === undefined ? 200 : 500,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

/** A vault path as a site URL path, each segment percent-encoded, as wikilinks link. */
function hrefOf(path: string): string {
  return `/${path.split("/").map(encodeURIComponent).join("/")}`;
}

/** The text a file shows as: a note's name without `.md`, any other file's name. */
function fileText(note: Note): string {
  return note.ext.toLowerCase() === "md" ? note.basename : note.name;
}

/** A cell value as a link, or as plain text with no link. */
type Piece = { text: string; href: string | undefined };

function pieces(value: Value, row: Note, vault: Vault): Piece[] {
  if (value === null) return [];
  if (Array.isArray(value)) return value.flatMap((item) => pieces(item, row, vault));
  if (value instanceof FileRef || value instanceof ThisRef) {
    return [{ text: fileText(value.note), href: hrefOf(value.note.path) }];
  }
  if (value instanceof Link) {
    const note = vault.resolve(value.target, row);
    // As a wikilink shows: the target as written, or a path's file name.
    const written = value.target.replace(/\.md$/i, "");
    const text = value.display ?? (note && written.includes("/") ? fileText(note) : written);
    return [{ text, href: note ? hrefOf(note.path) : undefined }];
  }
  if (value instanceof Date) return [{ text: isoDate(value), href: undefined }];
  if (value === true) return [{ text: "✓", href: undefined }];
  if (value === false) return [];
  return [{ text: display(value), href: undefined }];
}

/** A card's cover: an image at a site path or `http(s)` URL, or a hex color. */
type Cover = { kind: "image"; src: string; onSite: boolean } | { kind: "color"; color: string };

const HEX_COLOR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/**
 * The cover a card's image property names, as the Obsidian help allows: a
 * vault image (by link, embed, or path), an external URL, or a hex color. A
 * value that names anything else, such as a note, has no cover.
 */
function coverOf(value: Value, row: Note, vault: Vault): Cover | undefined {
  if (Array.isArray(value)) return value.length > 0 ? coverOf(value[0]!, row, vault) : undefined;
  if (value instanceof FileRef || value instanceof ThisRef) return imageFile(value.note.path);
  if (value instanceof Link) return imageFile(vault.resolve(value.target, row)?.path);
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (HEX_COLOR.test(text)) return { kind: "color", color: text };
  if (/^https?:\/\//i.test(text)) {
    try {
      return { kind: "image", src: new URL(text).href, onSite: false };
    } catch {
      return undefined;
    }
  }
  const target = parseWikilink(text)?.link.target ?? text;
  return target === "" ? undefined : imageFile(vault.resolve(target, row)?.path);
}

function imageFile(path: string | undefined): Cover | undefined {
  return path !== undefined && isImagePath(path) ? { kind: "image", src: hrefOf(path), onSite: true } : undefined;
}

/** The note shown under a view whose type this server draws as a table. */
function typeNote(view: ViewResult): string | undefined {
  return view.type === "table" || view.layout !== undefined
    ? undefined
    : `Shown as a table; in Obsidian this is a ${view.type} view.`;
}

/** A group heading's text: its value, or `None` for the empty group. */
function groupText(label: string): string {
  return label === "" ? "None" : label;
}

/** The views as an HTML fragment: warnings, then a section per view. */
export function baseHtml(result: BaseResult, vault: Vault): string {
  let html = "";
  for (const warning of result.warnings) {
    html += `<p class="base-warning">${escapeHtml(warning)}</p>\n`;
  }
  for (const view of result.views) {
    html += `<section class="base-view">\n<h2>${escapeHtml(view.name)}</h2>\n`;
    const note = typeNote(view);
    if (note) html += `<p class="base-view-type">${escapeHtml(note)}</p>\n`;
    for (const group of view.groups) {
      if (group.label !== undefined) html += `<h3>${escapeHtml(groupText(group.label))}</h3>\n`;
      const cells = group.rows.map((row) => row.cells.map((value) => cellHtml(value, row.note, vault)));
      switch (view.layout?.kind) {
        case "list":
          html += listHtml(view.layout, cells);
          break;
        case "cards":
          html += cardsHtml(view.layout, view.columns, group.rows, cells, vault);
          break;
        case undefined:
          html += tableHtml(view.columns, cells);
      }
    }
    html += "</section>\n";
  }
  return html;
}

function cellHtml(value: Value, row: Note, vault: Vault): string {
  return pieces(value, row, vault)
    .map((p) =>
      p.href === undefined ? escapeHtml(p.text) : `<a href="${escapeHtml(p.href)}">${escapeHtml(p.text)}</a>`,
    )
    .join(", ");
}

const NO_ROWS = "No notes match.";

/** `cells`: per row, each column's value as HTML. */
function tableHtml(columns: Column[], cells: string[][]): string {
  let html = "<table>\n<thead><tr>";
  for (const column of columns) html += `<th>${escapeHtml(column.label)}</th>`;
  html += "</tr></thead>\n<tbody>\n";
  for (const row of cells) html += `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>\n`;
  if (cells.length === 0) html += `<tr class="empty"><td colspan="${columns.length}">${NO_ROWS}</td></tr>\n`;
  return `${html}</tbody>\n</table>\n`;
}

/**
 * One item per row: the first column, then the others that have a value,
 * inline between separators or nested beneath it.
 */
function listHtml(layout: ListLayout, cells: string[][]): string {
  if (cells.length === 0) return `<p class="base-empty">${NO_ROWS}</p>\n`;
  const tag = layout.markers === "numbers" ? "ol" : "ul";
  const plain = layout.markers === "none" ? " base-list-plain" : "";
  let html = `<${tag} class="base-list${plain}">\n`;
  for (const [first = "", ...rest] of cells) {
    const props = rest.filter((cell) => cell !== "");
    if (layout.indentProperties) {
      const nested = props.map((cell) => `<li>${cell}</li>`).join("");
      html += `<li>${first}${nested === "" ? "" : `<ul>${nested}</ul>`}</li>\n`;
    } else {
      const separator = `<span class="base-list-separator">${escapeHtml(layout.separator)}</span>`;
      html += `<li>${[first, ...props].filter((cell) => cell !== "").join(separator)}</li>\n`;
    }
  }
  return `${html}</${tag}>\n`;
}

/**
 * A grid of cards: cover, the first column as the title, then labeled values.
 * With an image property, a card whose value names no image gets a blank cover.
 */
function cardsHtml(layout: CardsLayout, columns: Column[], rows: Row[], cells: string[][], vault: Vault): string {
  if (rows.length === 0) return `<p class="base-empty">${NO_ROWS}</p>\n`;
  const style =
    `--base-card-size: ${layout.cardSize}px; --base-card-aspect: 1 / ${layout.imageAspectRatio}; ` +
    `--base-card-fit: ${layout.imageFit}`;
  let html = `<div class="base-cards" style="${style}">\n`;
  for (const [i, row] of rows.entries()) {
    const [title = "", ...rest] = cells[i]!;
    html += `<article class="base-card">`;
    const cover = coverOf(row.image, row.note, vault);
    if (cover?.kind === "image") {
      html += `<div class="base-card-cover"><img src="${escapeHtml(cover.src)}" alt="" loading="lazy"></div>`;
    } else if (cover?.kind === "color") {
      html += `<div class="base-card-cover" style="background-color: ${cover.color}"></div>`;
    } else if (layout.image !== undefined) {
      // A blank cover keeps the card the height of its neighbors, as Obsidian draws it.
      html += `<div class="base-card-cover"></div>`;
    }
    html += `<div class="base-card-body"><div class="base-card-title">${title}</div>`;
    const props = rest
      .map((cell, j) => [columns[j + 1]!.label, cell] as const)
      .filter(([, cell]) => cell !== "")
      .map(([label, cell]) => `<div><dt>${escapeHtml(label)}</dt><dd>${cell}</dd></div>`);
    if (props.length > 0) html += `<dl>${props.join("")}</dl>`;
    html += "</div></article>\n";
  }
  return `${html}</div>\n`;
}

/**
 * The base as Markdown: `# title`, then per view `## name` and its table, list, or cards.
 * Links are absolute, built on `origin`, for readers that strip HTML.
 */
export function baseMarkdown(title: string, result: BaseResult, vault: Vault, origin: string): string {
  return `# ${inline(title)}\n\n${baseViewsMarkdown(result, vault, origin)}`;
}

/** The views as Markdown, without a title: what an embed of the base shows. */
export function baseViewsMarkdown(result: BaseResult, vault: Vault, origin: string): string {
  const lines: string[] = [];
  for (const warning of result.warnings) lines.push(`*${inline(warning)}*`, "");
  for (const view of result.views) {
    lines.push(`## ${inline(view.name)}`, "");
    const note = typeNote(view);
    if (note) lines.push(`*${inline(note)}*`, "");
    for (const group of view.groups) {
      if (group.label !== undefined) lines.push(`### ${inline(groupText(group.label))}`, "");
      if (group.rows.length === 0) {
        lines.push(NO_ROWS, "");
        continue;
      }
      const cells = group.rows.map((row) => row.cells.map((value) => cellMarkdown(value, row.note, vault, origin)));
      switch (view.layout?.kind) {
        case "list":
          lines.push(...listMarkdown(view.layout, cells));
          break;
        case "cards": {
          const heading = group.label === undefined ? "###" : "####";
          for (const [i, row] of group.rows.entries()) {
            const [title = "", ...rest] = cells[i]!;
            lines.push(`${heading} ${title}`, "");
            const cover = coverOf(row.image, row.note, vault);
            if (cover?.kind === "image") lines.push(`![](${cover.onSite ? absolute(cover.src, origin) : parens(cover.src)})`, "");
            const props = rest.flatMap((cell, j) => (cell === "" ? [] : [`- ${inline(view.columns[j + 1]!.label)}: ${cell}`]));
            if (props.length > 0) lines.push(...props, "");
          }
          break;
        }
        case undefined:
          lines.push(`| ${view.columns.map((c) => inline(c.label)).join(" | ")} |`);
          lines.push(`| ${view.columns.map(() => "---").join(" | ")} |`);
          for (const row of cells) lines.push(`| ${row.join(" | ")} |`);
          lines.push("");
      }
    }
  }
  return lines.join("\n");
}

function cellMarkdown(value: Value, row: Note, vault: Vault, origin: string): string {
  return pieces(value, row, vault)
    .map((p) => (p.href === undefined ? inline(p.text) : `[${inline(p.text)}](${absolute(p.href, origin)})`))
    .join(", ");
}

/**
 * The list as Markdown lines, as {@link listHtml} draws it. Unmarked items
 * are paragraphs, since a Markdown list always has markers.
 */
function listMarkdown(layout: ListLayout, cells: string[][]): string[] {
  const lines: string[] = [];
  for (const [i, [first = "", ...rest]] of cells.entries()) {
    const marker = { bullets: "- ", numbers: `${i + 1}. `, none: "" }[layout.markers];
    const props = rest.filter((cell) => cell !== "");
    if (layout.indentProperties) {
      lines.push(`${marker}${first}`, ...props.map((cell) => `${" ".repeat(marker.length)}- ${cell}`));
    } else {
      lines.push(`${marker}${[first, ...props].filter((cell) => cell !== "").join(inline(layout.separator))}`);
    }
    if (layout.markers === "none") lines.push("");
  }
  if (layout.markers !== "none") lines.push("");
  return lines;
}

/** Text for one line of Markdown: newlines become spaces, syntax is escaped. */
function inline(text: string): string {
  return text.replace(/\s*[\r\n]+\s*/g, " ").replace(/[\\`*_[\]<>|]/g, "\\$&");
}

/** A site path on `origin`, with parentheses encoded so they cannot end the link. */
function absolute(path: string, origin: string): string {
  return parens(origin + path);
}

function parens(url: string): string {
  return url.replace(/\(/g, "%28").replace(/\)/g, "%29");
}
