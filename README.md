# Outpost

Outpost is a folder-based web server for many domains. You give each domain a
folder, and Outpost serves that folder for requests whose `Host` header names
the domain. It serves HTML, images, and other static files as they are, and it
renders Markdown and OPML into HTML pages. Outpost is a [Hono](https://hono.dev/)
and TypeScript app, inspired by Dave Winer's
[PagePark](https://github.com/scripting/pagepark).

## Publish your Obsidian notes as a website

You write notes in [Obsidian](https://obsidian.md/). The
[Sync Engine](https://sync.consensia.cc/) plugin copies your vault into a domain
folder over WebDAV. Outpost serves that folder as a website.

```
Obsidian vault
  -> Sync Engine plugin (WebDAV client)
  -> https://notes.example.com/webdav/   (Outpost WebDAV, Basic auth)
  -> domains/notes.example.com/          (a folder on your server)
  -> https://notes.example.com/          (the public website)
```

What you get:

- Each Markdown note is an HTML page, wrapped in a template that you can change.
- `[[Wikilinks]]` and `![[image embeds]]` work, and resolve to the same note
  Obsidian would open, including by a note's `aliases`.
- A note's `title`, `description`, and `image` properties fill the page title
  and its link previews.
- Markdown readers such as BonBon get each note, and each folder listing, as
  Markdown.
- Callouts, `==highlights==`, and `[[Note#^block]]` links render as they do in
  Obsidian.
- Embeds (`![[Note]]`, `![[Note#Heading]]`, `![[Note#^block]]`,
  `![[Books.base]]`) show the note, section, block, or base in place, in HTML
  and in the raw Markdown that BonBon reads.
- `%%Comments%%` stay private. The site never shows them, in HTML or in raw
  Markdown.
- Obsidian Bases (`.base` files) render as tables of your notes. An
  `index.base` can be the home page or a folder's index.
- A folder without an `index.md` shows a list of its notes and subfolders.
- The `.obsidian/` folder and every other name that starts with `.` or `_` stay
  private. The public site never serves them.
- A `public` or `private` property keeps a note on or off the public site, with
  a per-domain default for notes that do not say.
- An admin page for each domain changes the site title, directory listings,
  WebDAV, and the password.

To set it up, follow [Publish an Obsidian vault](docs/obsidian.md).

## Quick start

Run the published image with Docker Compose. Save this file as `compose.yaml`:

```yaml
services:
  outpost:
    image: ghcr.io/geekitycom/outpost:latest
    restart: unless-stopped
    ports:
      - 127.0.0.1:3000:3000
    volumes:
      - ./domains:/domains
```

Start it and check that it answers:

```sh
docker compose up -d
curl http://127.0.0.1:3000/healthz     # ok
curl http://127.0.0.1:3000/            # the welcome page
```

Put a reverse proxy such as Caddy in front of it for HTTPS. See
[Deployment](docs/deployment.md).

To run from a checkout instead, you need Node 24.22.1 or later. Node 25 and
later no longer include corepack, so install it first on those versions:

```sh
npm install -g corepack                # Node 25+ only
corepack enable
pnpm install
pnpm dev                               # http://127.0.0.1:3000
```

## Configure a domain

Each domain folder can hold a `config.json`. This one turns on the admin page,
WebDAV, and directory listings for `notes.example.com`:

```json
{
  "siteTitle": "My Notes",
  "directoryListing": true,
  "admin": {
    "enabled": true,
    "username": "andrew",
    "passwordHash": "scrypt$16384$8$1$<salt>$<hash>"
  },
  "webdav": {
    "enabled": true
  }
}
```

Save it as `domains/notes.example.com/config.json`. Make the `passwordHash`
value with `pnpm hash-password`, or with
`docker compose exec outpost node dist/cli/hash-password.js` in the container.

## Documentation

- [Publish an Obsidian vault](docs/obsidian.md): a tutorial from an empty
  server to a synced, public notes site.
- [Domains and routing](docs/domains.md): how a request's host picks a folder,
  how paths map to files, and which files are never served.
- [Rendering and templates](docs/rendering.md): how Markdown and OPML become
  pages, raw-source requests, caching, and template overrides.
- [Obsidian wikilinks](docs/wikilinks.md): supported `[[link]]` syntax and how
  Outpost picks the target note.
- [Obsidian syntax](docs/obsidian-syntax.md): comments and the other syntax
  Obsidian adds to Markdown.
- [Obsidian Bases](docs/bases.md): `.base` files as pages, `index.base`,
  supported views and functions, and limits.
- [Front matter and private notes](docs/visibility.md): how front matter is
  handled and how to keep notes off the public site.
- [Configuration](docs/configuration.md): every environment variable and every
  `config.json` key.
- [Admin page](docs/admin.md): the password-protected settings page for a
  domain.
- [WebDAV](docs/webdav.md): mount a domain folder in Finder, Explorer, rclone,
  or Sync Engine.
- [Deployment](docs/deployment.md): Docker, Compose, Dockge, Caddy, and
  published images.
- [Development](docs/development.md): scripts, tests, commit rules, and
  releases.

## License

MIT. See [LICENSE](LICENSE).
