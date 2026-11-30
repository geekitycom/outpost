# WebDAV

WebDAV is an optional endpoint for browsing and editing a domain's files. Use
it from macOS Finder, Windows Explorer, or any WebDAV client.

## Settings

Turn WebDAV on with a `webdav` object in the domain's `config.json`, or with
the WebDAV checkbox on the [admin page](admin.md):

```json
{
  "admin": {
    "username": "andrew",
    "passwordHash": "scrypt$16384$8$1$<salt>$<hash>"
  },
  "webdav": {
    "enabled": true,
    "path": "/webdav",
    "readOnly": false
  }
}
```

| Key | Description |
|-----|-------------|
| `enabled` | Must be `true`, a JSON boolean, to turn WebDAV on. |
| `path` | The URL path of the WebDAV folder. The default is `/webdav`. The rules for [`admin.path`](admin.md#settings) apply. |
| `readOnly` | When `true`, clients can browse and download, but every change gets `403 Forbidden`. |

### Credentials

WebDAV has no login of its own. It uses the `username` and `passwordHash`, or
`password`, of the merged `admin` object. WebDAV works only when those are
set. `admin.enabled` does not need to be `true`, so you can use WebDAV without
the admin page. A change to the admin password also changes the WebDAV
password.

### Cascade

The `webdav` object [merges down the cascade](configuration.md#how-settings-merge)
one field at a time, like `admin`. To turn WebDAV on for every domain, put
`"webdav": { "enabled": true }` in `domains/default/config.json`.

### Path

WebDAV answers at its path and every path below it. Site files at those paths
are hidden. If the WebDAV path is the admin page's path, or contains it,
WebDAV stays off and Outpost logs a warning.

## What a client sees

WebDAV shows only the exact host folder, `domains/<host>/`. It never shows the
wildcard, default, or example folders. Outpost creates the host folder on the
first write. Files are read and written as raw bytes. WebDAV does not render
Markdown or OPML.

These files are hidden from listings, return `404` to reads, and return `403`
to writes, deletes, copies, and moves:

- `config.json` at the top of the host folder, because it holds the password
  hash.
- Outpost's temporary files, named `.<name>.<12 hex digits>.tmp`. They exist
  only while a save is in progress.

A client can see and edit every other name. That includes dot-files such as
`.obsidian/` and `.DS_Store`, and folders such as `_templates/`. The public
site never serves a path with a segment that starts with `.` or `_`, so these
stay private to WebDAV.

## Connect a client

Use the URL `https://<host>/webdav/` with the admin username and password.

- **macOS Finder**: select **Go > Connect to Server** (Command-K), then enter
  the URL.
- **Windows Explorer**: select **Map network drive > Connect to a Web site**,
  then enter the URL. Windows sends Basic auth only over HTTPS.
- **rclone**: run
  `rclone config create site webdav url=https://<host>/webdav/ vendor=other user=andrew pass=$(rclone obscure 'PASSWORD')`,
  then `rclone ls site:`.
- **cadaver**: run `cadaver https://<host>/webdav/`.

### Sync Engine for Obsidian

In the Sync Engine plugin, add a WebDAV remote with these settings:

- **Server URL**: `https://<host>/webdav/`, or your configured `path`.
- **Authentication**: Basic, with the admin username and password.
- **File metadata**: off. Outpost accepts `PROPPATCH` but stores no dead
  properties, so the metadata that Sync Engine writes does not read back.
- **Nextcloud chunked upload**: off. Outpost is not Nextcloud. A plain `PUT`
  sends whole files.
- **Depth infinity**: on is fine. One `Depth: infinity` listing is faster than
  one request per folder.

Sync Engine syncs the vault's `.obsidian/` folder like any other folder. For
a full walkthrough, see [Publish an Obsidian vault](obsidian.md).

## Protocol notes

- Every request needs Basic auth, `OPTIONS` included. Every response has
  `Cache-Control: no-store`. Serve WebDAV only over HTTPS.
- `PROPFIND` with `Depth: infinity`, or with no `Depth`, returns the whole
  tree. Symlinks that point outside the host folder are left out. A symlink
  loop is listed once and not followed. Every `PROPFIND` returns the same live
  properties, whatever the request body asks for.
- `GET` supports a single byte range (`Range: bytes=a-b`, `a-`, or `-n`) with
  `206 Partial Content`. It supports `If-Range` with an ETag or the exact
  `Last-Modified` date. A range past the end gets `416`. A multi-range or
  malformed `Range` header gets the whole file.
- The ETag combines the file's inode, size, and modification time to the
  microsecond. `PUT` returns the new ETag, and `MOVE` keeps it.
- Locks are advisory. `LOCK` returns a token so that Finder and Explorer mount
  the folder read-write, but Outpost does not enforce the lock. Two clients
  can still overwrite each other's changes.
- `PROPPATCH` accepts every change and stores nothing. Finder and Explorer set
  properties after a copy, and they treat a refusal as a failed copy.
- `PUT` writes to a hidden temporary file next to the target, then renames
  it. Readers never see a half-written file.
