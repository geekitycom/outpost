# Rendering and templates

Outpost serves most files as they are. It renders Markdown, OPML, and Obsidian
Bases files into HTML pages on the server. This page lists how each file type is served, how to
get the raw source of a rendered file, and how to change the page templates.

## File types

| Extension | Behavior |
|-----------|----------|
| `.md` | Rendered to HTML in a template, as `text/html`. The page title and description come from the note; see [Page metadata](#page-metadata). The page links to its source with `<link rel="alternate" type="text/markdown">`. Obsidian `[[wikilinks]]` become links; see [Obsidian wikilinks](wikilinks.md). Other Obsidian syntax, such as `%%comments%%`, is handled too; see [Obsidian syntax](obsidian-syntax.md). YAML front matter is not rendered, and it can make the note private; see [Front matter and private notes](visibility.md). |
| `.opml` | Rendered as a collapsible outline, as `text/html`. Each headline's `text` is rendered as inline Markdown, so links, `## ` headings, and raw HTML pass through. The attributes `flBulletedSubs` and `flNumberedSubs` mark a headline's children with bullets or numbers. `collapse="true"` starts a headline collapsed. The page title is the OPML `<head><title>`, then `siteTitle`, then the file name. The page links to its source with `<link rel="alternate" type="text/x-opml">`. Malformed OPML returns a plain-text 500. |
| `.base` | An [Obsidian base](bases.md), rendered as one table per view, as `text/html`. The rows are the public notes of the vault. The page title is `siteTitle`, and without that, the file name. The page links to a Markdown version with `<link rel="alternate" type="text/markdown">`. A malformed base returns a 500 error page. Outpost never serves the base's YAML. |
| `.html`, `.htm` | Served as they are, as `text/html`. |
| `.js` | Served as a static file, as `text/javascript`. Outpost never runs it. |
| Images and other files | Served as they are, with a MIME type from the extension. |
| No extension | Served with `defaultType`, which is `text/html` by default. If the domain sets `defaultExtension`, Outpost treats the file as if it had that extension. |

A real extension always wins over `defaultExtension`. `defaultExtension` takes
precedence over `defaultType` for a file with no extension. See
[Configuration](configuration.md#configjson-keys).

## Page metadata

A Markdown page's `<head>` describes the note for browsers, search engines,
and link previews. Outpost reads these front matter properties:

| Property | Used for |
|----------|----------|
| `title` | `<title>` and `og:title`. |
| `description` | `<meta name="description">` and `og:description`. |
| `image`, or `cover` when `image` is absent | `og:image`. |

The page title is the first of these that exists:

1. The front matter `title`.
2. The text of the first `# H1` heading.
3. The domain's `siteTitle`.
4. The file name without its extension.

The page also gets `og:url`, the page's own URL, and a `twitter:card` tag. The
card is `summary_large_image` when the note has an image, and `summary`
otherwise.

The image can be an absolute URL, a path relative to the page, or a wikilink
such as `"[[cover.png]]"` that resolves to a file in the vault. Outpost makes
it an absolute URL. An image that is not `http` or `https` is ignored. Every
value is HTML-escaped.

```yaml
---
title: Weekly review
description: What shipped this week, and what is next.
image: ../attachments/review.png
---
```

## Raw source

A rendered file can also be served as its source:

- For `.md`, send `Accept: text/markdown`, or add `?format=md` or
  `?format=markdown`. Outpost returns the Markdown as `text/markdown`, without
  its [`%%comments%%`](obsidian-syntax.md#comments). With
  `convertObsidianMarkdown` on, its Obsidian syntax becomes standard Markdown;
  see [Raw Markdown output](obsidian-syntax.md#raw-markdown-output).
- For `.opml`, send `Accept: text/x-opml`, or add `?format=opml`. Outpost
  returns the OPML XML as `text/x-opml`.
- For `.base`, send `Accept: text/markdown`, or add `?format=md` or
  `?format=markdown`. Outpost returns the views as Markdown tables, as
  `text/markdown`, not the YAML source. See
  [Raw Markdown output](bases.md#raw-markdown-output).

```sh
curl 'https://example.com/notes/today.md?format=md'
```

## Stylesheets and icons

All rendered pages share one Eta layout, `_templates/layout.eta`. The layout
links one stylesheet, `/css/site.css`, on every page. It also links the
standard icon set: `favicon.ico`, `favicon-16x16.png`, `favicon-32x32.png`,
`apple-touch-icon.png`, and `site.webmanifest`, which names the
`android-chrome-*.png` icons.

`site.css` holds the whole public theme. To restyle a site, give the domain
its own `css/site.css`. The file starts with color tokens, such as
`--color-accent` and `--color-muted`, with a light and a dark value for each.
Change a token to change that color on every page.

Rules for one page type sit under that page's `<body>` class: `page-markdown`,
`page-base`, `page-opml`, `page-directory`, or `page-404`. Each page template
passes its class to the layout as `bodyClass`. If you write your own page
template, pass the same `bodyClass`, or the page gets only the base styles.

The admin page also links `/css/admin.css`. A page template can add one
stylesheet of its own this way: when it passes `stylesheet: "<name>"`, the
layout links `/css/<name>.css` after `site.css`.

Earlier versions linked `base.css` and one file per page type: `markdown.css`,
`opml.css`, `bases.css`, `404.css`, and `directory.css`. The shipped
templates no longer link them. If a domain overrides one of these files, move
its rules into the domain's own `site.css`.

Outpost serves these files through the same cascade as every other file. A
domain can replace any `css/*.css` file or icon with its own copy. The
[admin page](admin.md#icons) can make a domain's full icon set from one
uploaded image. Every asset
comes from Outpost on the same origin. No page loads anything from a CDN or
another host.

## Caching

- Static files other than HTML are sent with
  `Cache-Control: public, max-age=3600` and a `Last-Modified` header. This
  covers CSS, icons, images, and JavaScript.
- HTML is sent without a cache header, so an edit shows on the next request.
  This covers static `.html` files, rendered Markdown, OPML, and Bases pages,
  and directory listings.

## Templates

Outpost wraps rendered pages in [Eta](https://eta.js.org) templates from the
`_templates/` folder of a domain:

```
domains/example.com/_templates/
├── layout.eta        # the shared page shell
├── markdown.eta      # wraps rendered Markdown
├── opml.eta          # wraps rendered OPML outlines
├── base.eta          # wraps rendered Obsidian Bases views
├── 404.eta           # the not-found page
├── directory.eta     # a folder's listing, when directoryListing is on
└── admin.eta         # the admin page
```

Outpost finds each template through the cascade. For a template named
`<name>`, it looks for `_templates/<name>.eta` in the exact-host folder, then
the wildcard folder, then the default folder, then the example folder. It uses
the first one it finds. To change one page for one domain, add only that
template. The domain keeps the rest.

The styled templates ship in `domains.example/default/_templates/`. If no
folder has a template, Outpost uses a minimal fallback that is built into the
app. Rendering never fails for lack of a template.

### Template data

Each template gets its data in Eta's `it` object. `<%= it.x %>` escapes a value
for HTML. `<%~ it.x %>` writes HTML that is already built, without escaping.

| Template | Data |
|----------|------|
| `markdown.eta` | `title`, `body`, `markdownHref`, and the optional `description`, `image`, and `url`; see [Page metadata](#page-metadata) |
| `opml.eta` | `title`, `header`, `meta`, `body` |
| `base.eta` | `title`, `markdownHref`, `body` |
| `404.eta` | `path`, which is optional |
| `directory.eta` | `title`, `path`, `entries`, and `parent`, an optional link to the parent folder |
| `admin.eta` | The settings form data |

For the exact shape of the `directory` and `admin` data, see
`DIRECTORY_FALLBACK` and `ADMIN_FALLBACK` in `src/render/templates.ts`.

Templates are trusted content. Outpost never serves `_templates/`, because a
path segment that starts with `_` returns 404.
