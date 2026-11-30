/**
 * Page templating for the self-contained renderers (Markdown, OPML, the 404
 * page, directory listings, and the admin page).
 *
 * Templates are [Eta](https://eta.js.org) sources: `<%= it.x %>` HTML-escapes a
 * value, `<%~ it.x %>` emits it raw. The real, styled templates live as `.eta`
 * files under a domain's `_templates/` folder and are loaded via
 * `loadTemplateSource`, cascading across the resolution roots. The `*_FALLBACK`
 * consts below are the emergency defaults used when no root supplies one.
 */

import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { Eta } from "eta";

/** Escape the five HTML-significant characters for safe interpolation. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Shared Eta instance; templates are trusted strings, so defaults are fine. */
const eta = new Eta();

// Resolve a bare template name used by `layout(...)`/`include(...)` against the
// current request's cascade roots (threaded in per-render via `withConfig`),
// so an override in an earlier root shadows a later one — the same order
// `loadTemplateSource` walks. Eta's default `readFile` then reads the absolute
// path returned here.
eta.resolvePath = function (name) {
  const roots =
    (this.config as unknown as { cascadeRoots?: string[] }).cascadeRoots ?? [];
  const file = name.endsWith(".eta") ? name : `${name}.eta`;
  for (const root of roots) {
    const p = join(root, "_templates", file);
    try {
      if (statSync(p).isFile()) return p;
    } catch {
      // Not in this root — try the next one.
    }
  }
  throw new Error(`Outpost: template "${name}" not found in any root`);
};

/**
 * Render an Eta template `source` with `data` exposed as `it`. `<%= it.x %>`
 * escapes; `<%~ it.x %>` emits raw HTML, so callers pass raw text for the
 * former and already-built HTML for the latter.
 *
 * `roots` are the request's cascade roots; a template that calls
 * `layout("layout")`/`include(...)` resolves those bare names against them (see
 * `eta.resolvePath`). The standalone `*_FALLBACK` consts call neither and so
 * render fine with the default empty `roots`.
 */
export function renderTemplate(
  source: string,
  data: Record<string, unknown> = {},
  roots: string[] = [],
): string {
  return eta
    .withConfig({ cascadeRoots: roots } as never)
    .renderString(source, data);
}

/**
 * Find a template by `name` (e.g. `"markdown"`) across `roots` in order,
 * returning the source of the first `<root>/_templates/<name>.eta` that reads
 * successfully, or `undefined` if none do. Paths are internal (not user input),
 * so a missing file is expected and simply falls through to the next root.
 */
export function loadTemplateSource(
  roots: string[],
  name: string,
): string | undefined {
  for (const root of roots) {
    try {
      return readFileSync(join(root, "_templates", `${name}.eta`), "utf8");
    } catch {
      // Not in this root — try the next one.
    }
  }
  return undefined;
}

/**
 * Emergency Markdown page template used when no `_templates/markdown.eta` is
 * found in any root. Self-contained (inline CSS, no external assets, no
 * scripts). Slots: `title`/`markdownHref` (escaped), `body` (already-rendered
 * HTML), and the optional `description`, `image`, and `url` (escaped) for the
 * description and Open Graph tags. The full styled version ships as
 * `domains.example/default/_templates/markdown.eta`.
 */
export const MARKDOWN_FALLBACK = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title><%= it.title %></title>
<% if (it.description) { %>
<meta name="description" content="<%= it.description %>">
<% } %>
<% if (it.url) { %>
<meta property="og:title" content="<%= it.title %>">
<meta property="og:url" content="<%= it.url %>">
<% if (it.description) { %>
<meta property="og:description" content="<%= it.description %>">
<% } %>
<% if (it.image) { %>
<meta property="og:image" content="<%= it.image %>">
<meta name="twitter:card" content="summary_large_image">
<% } else { %>
<meta name="twitter:card" content="summary">
<% } %>
<% } %>
<link rel="alternate" type="text/markdown" href="<%= it.markdownHref %>" title="Markdown">
<style>
:root { color-scheme: light dark; }
body {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  line-height: 1.6;
  max-width: 46rem;
  margin: 0 auto;
  padding: 2rem 1rem;
}
</style>
</head>
<body>
<main>
<%~ it.body %>
</main>
</body>
</html>
`;

/**
 * Emergency OPML page template used when no `_templates/opml.eta` is found in
 * any root. Self-contained (inline CSS, no external assets, no scripts). Slots:
 * `title`/`header` (escaped) and `meta`/`body` (already-built HTML). The full
 * styled version ships as `domains.example/default/_templates/opml.eta`.
 */
export const OPML_FALLBACK = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title><%= it.title %></title>
<link rel="alternate" type="text/x-opml" href="<%= it.opmlHref %>" title="OPML">
<style>
:root { color-scheme: light dark; }
body {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  line-height: 1.5;
  max-width: 52rem;
  margin: 0 auto;
  padding: 2rem 1rem;
}
ul.outline, ul.outline ul, ul.outline ol { list-style: none; margin: 0; padding-left: 1.25em; }
.opml-meta { color: #59636e; font-size: 0.9em; }
</style>
</head>
<body>
<main>
<header>
<h1><%= it.header %></h1>
<%~ it.meta %>
</header>
<%~ it.body %>
</main>
</body>
</html>
`;

/**
 * Emergency Obsidian Bases page template used when no `_templates/base.eta` is
 * found in any root. Self-contained (inline CSS, no external assets, no
 * scripts). Slots: `title`/`markdownHref` (escaped) and `body` (the views,
 * already-built HTML). The styled version ships as
 * `domains.example/default/_templates/base.eta`.
 */
export const BASE_FALLBACK = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title><%= it.title %></title>
<link rel="alternate" type="text/markdown" href="<%= it.markdownHref %>" title="Markdown">
<style>
:root { color-scheme: light dark; }
body {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  line-height: 1.5;
  max-width: 52rem;
  margin: 0 auto;
  padding: 2rem 1rem;
}
table { width: 100%; border-collapse: collapse; }
th, td { text-align: left; padding: 0.25rem 0.5rem; }
.base-warning, .base-view-type { color: #59636e; font-size: 0.9em; }
.base-list-plain, .base-list-plain ul { list-style: none; }
.base-list-separator { white-space: pre; }
.base-cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(var(--base-card-size, 200px), 100%), 1fr));
  gap: 1rem;
}
.base-card { border: 1px solid #8888; border-radius: 8px; overflow: hidden; }
.base-card-cover { aspect-ratio: var(--base-card-aspect, 1 / 1); }
.base-card-cover img { display: block; width: 100%; height: 100%; object-fit: var(--base-card-fit, cover); }
.base-card-body { padding: 0.5rem 0.75rem; }
.base-card-title { font-weight: 600; }
.base-card dl, .base-card dd { margin: 0; }
.base-card dt { display: inline; color: #59636e; }
.base-card dt::after { content: ": "; }
.base-card dd { display: inline; }
</style>
</head>
<body>
<main>
<h1><%= it.title %></h1>
<%~ it.body %>
</main>
</body>
</html>
`;

/**
 * Emergency 404 page template used when no `_templates/404.eta` is found in any
 * root. Self-contained (inline CSS, no external assets, no scripts). The
 * optional `path` slot names the missing resource when the caller supplies it.
 */
export const NOT_FOUND_FALLBACK = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>404 Not Found</title>
<style>
:root { color-scheme: light dark; }
body {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  line-height: 1.6;
  text-align: center;
  margin: 0 auto;
  padding: 4rem 1rem;
}
h1 { font-size: 4em; margin: 0; color: #59636e; }
</style>
</head>
<body>
<main>
<h1>404</h1>
<p>Not Found</p>
<% if (it.path) { %>
<p><code><%= it.path %></code> could not be found.</p>
<% } %>
</main>
</body>
</html>
`;

/**
 * Emergency directory listing template used when no `_templates/directory.eta`
 * is found in any root. Self-contained (inline CSS, no external assets, no
 * scripts). Slots, all escaped: `title`, `path`, optional `parent` (the parent
 * directory's href), and `entries` (each with `name`, `href`, `isDirectory`, `title`,
 * `size`, `sizeText`, `modified`, `modifiedText`). The styled version ships as
 * `domains.example/default/_templates/directory.eta`.
 */
export const DIRECTORY_FALLBACK = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title><%= it.title %></title>
<style>
:root { color-scheme: light dark; }
body {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  line-height: 1.5;
  max-width: 46rem;
  margin: 0 auto;
  padding: 2rem 1rem;
}
table { width: 100%; border-collapse: collapse; }
th, td { text-align: left; padding: 0.25rem 0.5rem; }
td.size, td.modified { color: #59636e; white-space: nowrap; }
</style>
</head>
<body>
<main>
<h1>Index of <code><%= it.path %></code></h1>
<table>
<thead><tr><th>Name</th><th>Size</th><th>Modified</th></tr></thead>
<tbody>
<% if (it.parent) { %>
<tr><td colspan="3"><a href="<%= it.parent %>">../</a></td></tr>
<% } %>
<% it.entries.forEach(function (e) { %>
<tr><td><a href="<%= e.href %>"><%= e.name %><% if (e.isDirectory) { %>/<% } %></a></td><td class="size"><%= e.sizeText %></td><td class="modified"><time datetime="<%= e.modified %>"><%= e.modifiedText %></time></td></tr>
<% }) %>
</tbody>
</table>
</main>
</body>
</html>
`;

/**
 * Emergency admin page template used when no `_templates/admin.eta` is found
 * in any root. Self-contained (inline CSS, no external assets, no scripts).
 * Slots, all escaped: `host`, `action`, `filePath`, `fileExists`,
 * `minPasswordLength`, optional `notice`/`error`, `fields` (each with `key`,
 * `label`, `help`, `value`, `placeholder`), `directoryListing` (the checkbox
 * state), `defaultVisibility` (`public` or `private`), `convertObsidianMarkdown` (the
 * checkbox state), and `webdav` (`enabled`,
 * `path`, `placeholder`, `readOnly`, and `url` when WebDAV is on). The styled version ships as
 * `domains.example/default/_templates/admin.eta`.
 */
export const ADMIN_FALLBACK = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Admin: <%= it.host %></title>
<style>
:root { color-scheme: light dark; }
body {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  line-height: 1.5;
  max-width: 36rem;
  margin: 0 auto;
  padding: 2rem 1rem;
}
label { display: block; font-weight: 600; margin-top: 1rem; }
input, select { width: 100%; font: inherit; box-sizing: border-box; }
input[type="checkbox"] { width: auto; }
label.check { font-weight: normal; }
.help, .hint { color: #59636e; font-size: 0.9em; margin: 0.25rem 0; }
.error { color: #d1242f; }
.icons img { vertical-align: middle; margin-right: 0.5rem; }
form + form { margin-top: 1.5rem; }
</style>
</head>
<body>
<main>
<h1>Settings for <code><%= it.host %></code></h1>
<% if (it.notice) { %>
<p class="notice" role="status"><%= it.notice %></p>
<% } %>
<% if (it.error) { %>
<p class="error" role="alert"><%= it.error %></p>
<% } %>
<form method="post" action="<%= it.action %>">
<fieldset>
<legend>Content</legend>
<p class="hint">Leave a field empty to inherit the value shown in grey.</p>
<% it.fields.forEach(function (f) { %>
<label for="<%= f.key %>"><%= f.label %></label>
<input id="<%= f.key %>" name="<%= f.key %>" type="text" value="<%= f.value %>" placeholder="<%= f.placeholder %>">
<p class="help"><%= f.help %></p>
<% }) %>
<input name="directoryListing" type="hidden" value="off">
<label class="check"><input name="directoryListing" type="checkbox"<% if (it.directoryListing) { %> checked<% } %>> Show directory listings</label>
<p class="help">List the files in a folder that has no index file, instead of showing 404.</p>
<label for="defaultVisibility">Default visibility for Markdown notes</label>
<select id="defaultVisibility" name="defaultVisibility">
<option value="public"<% if (it.defaultVisibility === "public") { %> selected<% } %>>Public</option>
<option value="private"<% if (it.defaultVisibility === "private") { %> selected<% } %>>Private</option>
</select>
<p class="help">Applies to notes whose front matter sets neither public nor private.</p>
<input name="convertObsidianMarkdown" type="hidden" value="off">
<label class="check"><input name="convertObsidianMarkdown" type="checkbox"<% if (it.convertObsidianMarkdown) { %> checked<% } %>> Convert Obsidian syntax to standard Markdown in raw Markdown</label>
<p class="help">When a note is fetched as Markdown, rewrite its [[wikilinks]] as standard links with full URLs, and its highlights, callouts, and block ids as plain Markdown, for other Markdown readers.</p>
</fieldset>
<fieldset>
<legend>WebDAV</legend>
<p class="hint">Edit this site's files with a WebDAV client. Sign in with the admin username and password.</p>
<% if (it.webdav.url) { %>
<p class="hint">Connect to <code><%= it.webdav.url %></code></p>
<% } %>
<label class="check"><input name="webdavEnabled" type="checkbox"<% if (it.webdav.enabled) { %> checked<% } %>> Enable WebDAV</label>
<label for="webdavPath">Path</label>
<input id="webdavPath" name="webdavPath" type="text" value="<%= it.webdav.path %>" placeholder="<%= it.webdav.placeholder %>">
<label class="check"><input name="webdavReadOnly" type="checkbox"<% if (it.webdav.readOnly) { %> checked<% } %>> Read-only</label>
</fieldset>
<fieldset>
<legend>Change password</legend>
<p class="hint">Leave both empty to keep the current password.</p>
<label for="newPassword">New password</label>
<input id="newPassword" name="newPassword" type="password" autocomplete="new-password" minlength="<%= it.minPasswordLength %>">
<label for="confirmPassword">Confirm new password</label>
<input id="confirmPassword" name="confirmPassword" type="password" autocomplete="new-password" minlength="<%= it.minPasswordLength %>">
</fieldset>
<p>Saves to <code><%= it.filePath %></code><% if (!it.fileExists) { %> (will be created)<% } %>.</p>
<button type="submit">Save</button>
</form>
<form method="post" action="<%= it.action %>" enctype="multipart/form-data">
<fieldset>
<legend>Icons</legend>
<p class="icons"><img src="/apple-touch-icon.png?v=<%= it.icons.version %>" width="60" height="60" alt="Touch icon"> <img src="/favicon-32x32.png?v=<%= it.icons.version %>" width="32" height="32" alt="Favicon"></p>
<p class="hint"><% if (it.icons.custom) { %>This site uses its own icons from <code><%= it.icons.folder %></code>.<% } else { %>This site has no icons of its own, so it uses the inherited default icons.<% } %></p>
<input name="action" type="hidden" value="favicon">
<label for="image">Upload an image</label>
<input id="image" name="image" type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml" required>
<p class="help">PNG, JPEG, WebP, GIF, or SVG, up to 5 MB. A raster image must be at least 512 pixels on its longer side. A square image works best; other shapes are centered on a transparent square. Outpost makes every icon size and the web manifest from it.</p>
<button type="submit">Upload icons</button>
</fieldset>
</form>
<form method="post" action="<%= it.action %>">
<fieldset>
<legend>Reset icons</legend>
<input name="action" type="hidden" value="favicon-reset">
<label class="check"><input name="confirmReset" type="checkbox" required> I understand this deletes <%= it.icons.files.join(", ") %> from this site's folder.</label>
<button type="submit">Reset to default icons</button>
</fieldset>
</form>
</main>
</body>
</html>
`;
