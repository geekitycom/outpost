# Domains and routing

Outpost picks the folder to serve from the request's `Host` header. This page
describes how a host becomes a list of folders, how a URL path becomes a file,
and which files Outpost never serves.

## Domain folders

The domains root holds one folder per domain. The root is `./domains` by
default. Set `OUTPOST_DOMAINS_DIR` to change it. In Docker it is the volume
mounted at `/domains`.

```
domains/
├── example.com/          # exact host match
│   └── index.html
├── *.example.net/        # wildcard: matches any a.example.net
│   └── index.html
└── default/              # local fallback when nothing else matches
    └── index.html
```

On first boot, if the domains root is missing, Outpost creates it empty. It
copies nothing into it.

## The cascade

Outpost turns the host into an ordered list of candidate folders, called the
cascade. It lowercases the host and removes any `:port` first. The list goes
from most specific to least specific, without duplicates:

1. `domains/<host>`, the exact match.
2. `domains/*.<rest>`, the wildcard. Outpost replaces the leftmost label with
   `*`. This applies only to a host with two or more labels. For example,
   `opml.localhost` gives `*.localhost`, and `blog.wild.com` gives
   `*.wild.com`.
3. `domains/<OUTPOST_DEFAULT_DOMAIN>`, the local fallback. The default name is
   `default`.
4. `domains.example/<OUTPOST_DEFAULT_DOMAIN>`, the example folder that ships
   with Outpost. It is the last folder before a 404. Set
   `OUTPOST_EXAMPLE_DIR` to use a different example directory.

Every lookup walks this list in order: the requested file, the merged
`config.json`, and the page templates. The first folder that has an answer
wins. An earlier folder shadows the later ones, and a file missing from one
folder falls through to the next.

The example folder is why a new checkout or an empty Docker volume serves the
welcome page at once. No local folder answers, so the request reaches
`domains.example/default`. Create `domains/default/` to replace the welcome
page:

```sh
mkdir -p domains/default
echo '<h1>Hello from Outpost</h1>' > domains/default/index.html
```

### A missing host

If the `Host` header is missing and `TRUST_FORWARDED_HEADERS` is on, Outpost
uses `X-Forwarded-Host`. A request with no host at all gets the 404 page. It
does not crash the server.

## Path resolution

Within a domain folder, Outpost resolves a URL path with these rules:

- Outpost decodes the path and resolves it against the folder.
- The resolved path must stay inside the domain folder. Outpost rejects `..`,
  encoded variants, backslashes, and null bytes.
- A path segment that starts with `_` or `.` returns 404.
- A path segment named `config.json`, in any letter case, returns 404.
- A directory URL without a trailing slash gets a 301 redirect that adds the
  slash.
- A directory URL with a trailing slash serves the directory's index file. The
  index file is `<indexFilename>.<ext>`. The base name is `index` by default.
  Outpost tries these extensions in order: `html`, `htm`, `md`, `opml`,
  `base`, `txt`, `js`. So an `index.base` can be a site's home page or a
  folder's index, and an `index.md` in the same folder wins over it. See
  [Obsidian Bases](bases.md). The response has a `Content-Location` header
  with the index file's own URL path, such as `/notes/index.md`,
  percent-encoded. A client such as BonBon uses it to resolve the page's
  relative links. A request for the index file's own URL, and a directory
  listing, have no such header.
- A directory with no index file returns 404. If `directoryListing` is on,
  Outpost lists the directory instead. See [Directory listings](#directory-listings).
- A missing file returns the 404 page. Outpost renders it from the `404`
  template in the cascade, or from a built-in fallback. See
  [Rendering and templates](rendering.md#templates).

## Directory listings

Set `"directoryListing": true` in `config.json`, or select **Show directory
listings** on the [admin page](admin.md), to list a folder that has no index
file. Without it, such a folder returns 404, or it falls through to the index
in a later folder of the cascade. At `/`, that is usually the welcome page.

- The listing shows one folder, in the cascade folder that has it. It does not
  merge folders from other cascade folders, and it does not fall through to a
  later folder's index.
- The listing leaves out names that start with `.` or `_`, `config.json`,
  anything that is not a regular file or folder, symlinks that point outside
  the domain folder, and [private notes](visibility.md). Folders come first,
  then files, sorted by name.
- A folder with an index file still serves the index.
- The trailing-slash redirect, the hidden-segment rule, and the containment
  rule still apply. `/_x/` and `/.x/` still return 404.
- The page is the `directory` template from the cascade. A domain can replace
  it with its own `_templates/directory.eta`.
- The `directoryListing` key merges down the cascade like the other keys.

A request that asks for Markdown gets the listing as Markdown, as
`text/markdown`. The rules are the same as for a
[note's raw Markdown](rendering.md#raw-source): `?format=md`,
`?format=markdown`, or `text/markdown` in the `Accept` header. BonBon sends
`Accept: text/markdown, text/x-opml`, so it gets this form:

```markdown
# /notes/

- [../](https://notes.example.com/)
- [Projects/](https://notes.example.com/notes/Projects/)
- [diagram.png](https://notes.example.com/notes/diagram.png)
- [Weekly review](https://notes.example.com/notes/2026-11-30.md)
```

- The heading is the folder's path. The root has no `../` link.
- A folder shows its name and `/`. A note shows its front matter `title`, or
  else its file name without `.md`. Another file shows its file name.
- The URLs are absolute, built the same way as in
  [converted raw Markdown](wikilinks.md#raw-markdown-output).
- The listing leaves out the same entries as the HTML page.

Directory listings suit a vault synced over [WebDAV](webdav.md). Obsidian
folders seldom have an `index.md`, so a listing makes them browsable.

## What Outpost does not do

Outpost serves files. It does not run Node apps or execute `.js` files. It
does not serve from S3 or GitHub, proxy or mirror remote sites, handle
WebSockets, or `eval` code. It has no configurable redirects. The legacy
implementation had these features, and Outpost removed them on purpose.
