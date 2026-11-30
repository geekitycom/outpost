/**
 * Serve a `.base` file: run it over the vault it was found in, then render
 * the views as an HTML page or, on request, as raw Markdown tables.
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
import { resolveWikilink } from "../wikilinks.js";
import { BASE_FALLBACK, escapeHtml, loadTemplateSource, renderTemplate } from "../render/templates.js";
import { BaseSyntaxError, parseBase } from "./base.js";
import { display, FileRef, isoDate, Link, ThisRef, type Value } from "./evaluate.js";
import { readNote, vaultNotes, type Note } from "./notes.js";
import { runBase, type BaseResult, type ViewResult } from "./query.js";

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

/** The note shown under a view whose type this server draws as a table. */
function typeNote(view: ViewResult): string | undefined {
  return view.type === "table" ? undefined : `Shown as a table; in Obsidian this is a ${view.type} view.`;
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
      if (group.label !== undefined) {
        html += `<h3>${escapeHtml(group.label === "" ? "None" : group.label)}</h3>\n`;
      }
      html += "<table>\n<thead><tr>";
      for (const column of view.columns) html += `<th>${escapeHtml(column.label)}</th>`;
      html += "</tr></thead>\n<tbody>\n";
      for (const row of group.rows) {
        html += "<tr>";
        for (const value of row.cells) {
          const cell = pieces(value, row.note, vault)
            .map((p) =>
              p.href === undefined
                ? escapeHtml(p.text)
                : `<a href="${escapeHtml(p.href)}">${escapeHtml(p.text)}</a>`,
            )
            .join(", ");
          html += `<td>${cell}</td>`;
        }
        html += "</tr>\n";
      }
      if (group.rows.length === 0) {
        html += `<tr class="empty"><td colspan="${view.columns.length}">No notes match.</td></tr>\n`;
      }
      html += "</tbody>\n</table>\n";
    }
    html += "</section>\n";
  }
  return html;
}

/**
 * The base as Markdown: `# title`, then per view `## name` and a GFM table.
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
      if (group.label !== undefined) lines.push(`### ${inline(group.label === "" ? "None" : group.label)}`, "");
      if (group.rows.length === 0) {
        lines.push("No notes match.", "");
        continue;
      }
      lines.push(`| ${view.columns.map((c) => inline(c.label)).join(" | ")} |`);
      lines.push(`| ${view.columns.map(() => "---").join(" | ")} |`);
      for (const row of group.rows) {
        const cells = row.cells.map((value) =>
          pieces(value, row.note, vault)
            .map((p) => (p.href === undefined ? inline(p.text) : `[${inline(p.text)}](${absolute(p.href, origin)})`))
            .join(", "),
        );
        lines.push(`| ${cells.join(" | ")} |`);
      }
      lines.push("");
    }
  }
  return lines.join("\n");
}

/** Text for one line of Markdown: newlines become spaces, syntax is escaped. */
function inline(text: string): string {
  return text.replace(/\s*[\r\n]+\s*/g, " ").replace(/[\\`*_[\]<>|]/g, "\\$&");
}

/** A site path on `origin`, with parentheses encoded so they cannot end the link. */
function absolute(path: string, origin: string): string {
  return (origin + path).replace(/\(/g, "%28").replace(/\)/g, "%29");
}
