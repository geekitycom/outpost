# Admin page

The admin page is an optional, password-protected page for one domain. It
changes these settings:

- `siteTitle`, `indexFilename`, `defaultType`, and `defaultExtension`.
- [`directoryListing`](domains.md#directory-listings).
- [`defaultVisibility`](visibility.md#set-the-default).
- [`convertObsidianMarkdown`](obsidian-syntax.md#raw-markdown-output).
- The [WebDAV](webdav.md) settings.
- The admin password.

## Settings

Turn the page on with an `admin` object in the domain's `config.json`:

```json
{
  "siteTitle": "My Site",
  "admin": {
    "enabled": true,
    "path": "/admin",
    "username": "andrew",
    "passwordHash": "scrypt$16384$8$1$<salt>$<hash>"
  }
}
```

| Key | Description |
|-----|-------------|
| `enabled` | Must be `true`, a JSON boolean, to turn the page on. |
| `path` | The URL path of the page. The default is `/admin`. The path must start with `/`. A path that is `/` or contains `..`, `//`, or `\` turns the page off. Outpost removes a trailing slash. |
| `username` | The login name. |
| `passwordHash` | The password as an scrypt hash. See [Make a password hash](#make-a-password-hash). |
| `password` | A plaintext password. Outpost uses it only when the same file has no `passwordHash`, and it logs a warning. |

The page is on only when `enabled` is `true` and both a username and a
password are set.

The `admin` object [merges down the cascade](configuration.md#how-settings-merge)
one field at a time. To turn the page on for every domain, put `enabled`,
`path`, and `username` in `domains/default/config.json`. Then give each host
its own `passwordHash`. `passwordHash` and `password` count as one setting, so
a host's hash replaces a plaintext password that the host inherits.

## Make a password hash

Run the command, then type the password on one line. The password must be at
least 8 characters.

```sh
pnpm hash-password                                         # from a checkout
docker compose exec outpost node dist/cli/hash-password.js # in Docker Compose
docker exec -it outpost node dist/cli/hash-password.js     # in a container named outpost
```

The command prints the hash. Copy it into `passwordHash`.

## How the page saves

The page answers at its exact path, with or without a trailing slash. A file
at that path is hidden.

- The page always writes `domains/<host>/config.json` for the host in the URL.
  It creates the folder if needed.
- It keeps the other keys in that file.
- An empty field removes its key, so the domain inherits the value. The field's
  placeholder shows the inherited value.
- The directory listing, wikilink, and WebDAV checkboxes, and the default
  visibility menu, write a key only when the value differs from what the host inherits,
  or when the host's file already sets the key.
- A new password is saved as `passwordHash`. The page removes any plaintext
  `password` from that file.
- If the existing file is not valid JSON, the page refuses to save and leaves
  the file unchanged.

To change `enabled`, `path`, or `username`, edit the file by hand.

## Security

- The page uses HTTP Basic auth, which sends the password with every request.
  Serve the page only over HTTPS. Caddy does this for you. WebDAV uses the same
  login.
- The page accepts a save only from the same origin. It checks the `Origin`
  header, or `Sec-Fetch-Site: same-origin`.
- Every admin response has `Cache-Control: no-store`.
- In Docker, the container user must be able to write to the `/domains`
  volume. That user is `node`, uid 1000. See
  [Deployment](deployment.md#volume-permissions).
