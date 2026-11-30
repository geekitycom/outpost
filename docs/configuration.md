# Configuration

Outpost reads two kinds of settings. Environment variables apply to the whole
server. A `config.json` file in a domain folder applies to that domain.

## Environment variables

Outpost reads these variables at startup, in `src/config.ts`:

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `3000` | The HTTP port. Your reverse proxy forwards to this port. Must be an integer, or Outpost exits at startup. |
| `HOST` | `127.0.0.1` | The bind address. The default allows connections only from the same machine, which means through the proxy. Set `0.0.0.0` inside Docker. |
| `OUTPOST_DOMAINS_DIR` | `./domains` | The domains root directory. In Docker, this is a mounted volume. |
| `OUTPOST_DEFAULT_DOMAIN` | `default` | The folder name to use when no exact or wildcard folder matches. |
| `OUTPOST_EXAMPLE_DIR` | `domains.example` in the app directory | The directory that holds the example folder, the last folder in the [cascade](domains.md#the-cascade). |
| `OUTPOST_INDEX_FILENAME` | `index` | The base name, without extension, of a directory's index file. |
| `OUTPOST_DEFAULT_TYPE` | `text/html` | The Content-Type for files with no extension. |
| `TRUST_FORWARDED_HEADERS` | `on` | Use `X-Forwarded-Host` when the `Host` header is missing. Set `off` if clients can reach Outpost without a trusted proxy in front. |

A boolean variable accepts `1`, `true`, `on`, or `yes` for true, and `0`,
`false`, `off`, or `no` for false. Outpost ignores any other value and uses the
default.

The Docker image sets `HOST=0.0.0.0` and `OUTPOST_DOMAINS_DIR=/domains`. See
[Deployment](deployment.md).

Outpost has no TLS of its own. A reverse proxy such as Caddy handles HTTPS and
forwards requests to `localhost:PORT`.

## `config.json` keys

A domain folder can hold an optional `config.json`. Outpost reads only the
keys below and ignores all others. A string value must not be empty. A boolean
value must be a JSON boolean, not a string. Outpost ignores a key with the
wrong type.

| Key | Description |
|-----|-------------|
| `siteTitle` | The page title for a Markdown or OPML page that has no title of its own. A `# H1` or OPML `<title>` in the document still wins. |
| `indexFilename` | The base name for directory index files. Overrides `OUTPOST_INDEX_FILENAME`. |
| `defaultType` | The Content-Type for files with no extension. Overrides `OUTPOST_DEFAULT_TYPE`. |
| `defaultExtension` | Serve a file with no extension as if it had this extension. For example, `md` renders such files as Markdown. Outpost removes leading dots and lowercases the value. A real extension always wins. For files with no extension, this takes precedence over `defaultType`. |
| `directoryListing` | `true` lists a folder that has no index file instead of returning 404. The default is `false`. See [Directory listings](domains.md#directory-listings). |
| `convertObsidianMarkdown` | `true` rewrites Obsidian syntax as standard Markdown in raw Markdown responses (`?format=md` or `Accept: text/markdown`): wikilinks become links, highlights become bold, callouts become plain blockquotes, and block ids are removed. The default is `false`. See [Raw Markdown output](obsidian-syntax.md#raw-markdown-output). |
| `defaultVisibility` | `"public"` or `"private"`: whether a Markdown note whose front matter does not decide is served. The default is `"public"`. See [Front matter and private notes](visibility.md). |
| `admin` | An object that turns on the [admin page](admin.md#settings) for the domain. It also holds the login that WebDAV uses. |
| `webdav` | An object that turns on [WebDAV](webdav.md#settings) for the domain. |

### Errors in the file

A missing file means the defaults apply. If the file is not valid JSON, or is
not a JSON object, Outpost logs a warning and uses the defaults. It does not
crash.

Outpost reads `config.json` on every request, so an edit applies at once.
Outpost never serves `config.json`. A request for it returns 404.

## How settings merge

Outpost reads `config.json` from every folder in the
[cascade](domains.md#the-cascade). It merges them key by key, and the most
specific folder wins. A `config.json` for an exact host overrides the default
folder's file one key at a time. A folder with no file, or with a malformed
file, adds nothing.

The `admin` and `webdav` objects merge one field at a time. For example, put
`enabled`, `path`, and `username` in `domains/default/config.json` to turn on
the admin page for every domain. Then give each host its own `passwordHash`.

A domain's own settings override the environment variables for that domain.
