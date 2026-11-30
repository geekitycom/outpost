# Publish an Obsidian vault

In this tutorial, you publish an Obsidian vault as a website. When you finish,
the [Sync Engine](https://sync.consensia.cc/) plugin copies your vault to
Outpost over WebDAV, and Outpost serves the notes at
`https://notes.example.com/`. Replace `notes.example.com` with your own host
name in every step.

## Before you start

You need:

- Outpost running in Docker, as described in [Deployment](deployment.md).
- Caddy, or another proxy, serving `notes.example.com` over HTTPS and
  forwarding to Outpost. WebDAV sends your password with every request, so
  HTTPS is required.
- Obsidian with the Sync Engine plugin installed.

The commands below run from the directory that holds your `compose.yaml` and
your `domains/` folder.

## 1. Create the domain folder

Create a folder named after the host:

```sh
mkdir -p domains/notes.example.com
sudo chown -R 1000:1000 domains/notes.example.com
```

The container runs as uid 1000, so it must own the folder to write your notes
into it.

## 2. Make a password hash

Run the hash command in the container. Type a password of at least 8
characters and press Enter:

```sh
docker compose exec outpost node dist/cli/hash-password.js
```

The command prints a line that starts with `scrypt$`. Copy it for the next
step.

## 3. Write `config.json`

Create `domains/notes.example.com/config.json` with this content. Put your own
user name in `username` and the hash from step 2 in `passwordHash`.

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

This file turns on three things:

- `webdav` opens the WebDAV folder at `https://notes.example.com/webdav/`.
- `admin` sets the login for WebDAV, and it turns on the admin page at
  `https://notes.example.com/admin`.
- `directoryListing` makes a folder without an `index.md` show a list of its
  notes.

Outpost reads `config.json` on each request, so you do not need to restart it.
To check the WebDAV login, run:

```sh
curl -u andrew -X PROPFIND -H 'Depth: 1' https://notes.example.com/webdav/
```

Enter your password. The response is XML that starts with `<?xml` and lists
the folder. A `401` means the user name or password is wrong. A `404` means
WebDAV is not on. Check the file for JSON errors.

## 4. Back up the domain folder

> **Warning:** On the first sync, Sync Engine can overwrite or delete files on
> the server that are not in your local vault. If the domain folder already
> has content, back it up before you connect.

```sh
tar czf notes-backup.tgz domains/notes.example.com
```

## 5. Connect Sync Engine

In Obsidian, open the Sync Engine settings and add a WebDAV remote:

- **Server URL**: `https://notes.example.com/webdav/`
- **Authentication**: Basic, with the user name and password from steps 2
  and 3.
- **File metadata**: off.
- **Nextcloud chunked upload**: off.
- **Depth infinity**: you can leave it on. It lists the whole vault in one
  request.

Run a sync. When it finishes, your notes are in
`domains/notes.example.com/` on the server:

```sh
ls domains/notes.example.com
```

For what each setting does, see [WebDAV](webdav.md#sync-engine-for-obsidian).

## 6. Visit the site

Open `https://notes.example.com/` in a browser:

- If your vault has an `index.md` at the top, you see it as a page.
- If it does not, you see a list of the vault's top-level notes and folders.
- Select a note to see it as a page. The first `# H1` in the note is the page
  title. Its `[[wikilinks]]` link to the other notes. See
  [Obsidian wikilinks](wikilinks.md).

Each folder without an `index.md` also shows a listing. To show a home page,
add `index.md` to the top of your vault and sync again.

## 7. Check what stays private

The public site never serves a path that has a segment that starts with `.` or
`_`, or a file named `config.json`. The vault's `.obsidian/` folder is private,
and so is `config.json` with your password hash:

```sh
curl -o /dev/null -w '%{http_code}\n' https://notes.example.com/.obsidian/app.json   # 404
curl -o /dev/null -w '%{http_code}\n' https://notes.example.com/config.json          # 404
```

Listings also leave out these names. To keep a note off the public site, put
it in a folder whose name starts with `_`, for example `_drafts/`. Sync Engine
still syncs that folder, because WebDAV shows every name except the top-level
`config.json`.

You can also keep a note private with a property. Add `private: true` to the
note's properties in Obsidian, and the public site treats it as missing.

If you want to publish only some notes, make private the default. Add
`"defaultVisibility": "private"` to `config.json`, or choose **Private** under
**Default visibility for Markdown notes** on the admin page. Then add
`public: true` to the properties of each note you want to publish. Sync Engine
still syncs every note. See [Front matter and private notes](visibility.md).

## Next steps

- Change settings in the browser at `https://notes.example.com/admin`. See
  [Admin page](admin.md).
- Change how notes look with your own templates and stylesheets. See
  [Rendering and templates](rendering.md#templates).
