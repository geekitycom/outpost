# Front matter and private notes

A Markdown note can start with a YAML front matter block, the same block that
Obsidian shows as properties. Outpost never renders the block. Two keys in it,
`public` and `private`, decide whether the public site serves the note. A
domain setting gives the answer for notes that do not say.

This applies to `.md` files, and to files with no extension when the domain
sets `"defaultExtension": "md"`. Other file types are always served.

## Front matter

The block starts on the first line of the file and ends at a line that is
`---` or `...`:

```markdown
---
title: Draft plan
private: true
---
# Draft plan
```

- The first line must be `---`. Trailing spaces, a UTF-8 byte order mark, and
  CRLF line endings are allowed.
- The closing line must end within the first 64 KB of the file. A file that
  starts with `---` and does not close in that space has no front matter, and
  Outpost renders the whole file.
- An empty block (`---` followed by `---`) has no keys.

The HTML page shows only the text after the block. The page title still comes
from the first `# H1` in that text. The raw Markdown (`?format=md` or
`Accept: text/markdown`) is the file exactly as stored, front matter included.

## Set the default

`defaultVisibility` in `config.json` sets the visibility of a note whose front
matter does not decide it:

```json
{
  "defaultVisibility": "private"
}
```

| Value | Effect |
|-------|--------|
| `"public"` | Every note is served unless it says otherwise. This is the default, so a site without the key behaves as before. |
| `"private"` | Only notes that say they are public are served. |

Outpost ignores any other value. The key
[merges down the cascade](configuration.md#how-settings-merge) like the other
keys. The [admin page](admin.md) sets it with **Default visibility for
Markdown notes**.

## Override one note

| Front matter | Result |
|--------------|--------|
| `public: true` | Public |
| `private: false` | Public |
| `private: true` | Private |
| `public: false` | Private |
| `public: true` and `private: true` | Private |
| `public: false` and `private: false` | Private |
| Neither key, or neither has a value below | `defaultVisibility` |

Outpost reads `true`, `1`, `"true"`, and `"1"` as true, and `false`, `0`,
`"false"`, and `"0"` as false. Text values ignore case, so `True` and `FALSE`
work. Any other value, such as `yes`, an empty value, or a list, counts as not
set. Key names also ignore case: `Private: true` makes a note private.

Private wins every conflict. If either key asks for private, the note is
private.

### Malformed front matter

If the block is not valid YAML, or is not a list of `key: value` pairs, the
note is private. Outpost logs a warning that names the file. Fix the block to
publish the note. A note that begins with a thematic break (`---`) followed by
text and another `---` is read as front matter, as Obsidian reads it, and so
becomes private. Start such a note with a blank line or a heading.

## What private hides

On the public site, a private note is absent:

- Its URL returns the same 404 page as a missing file, for the HTML page and
  for the raw Markdown. Nothing in the response tells the two apart. If a later
  folder of the [cascade](domains.md#the-cascade) has a file at the same path,
  that file is served instead, as it would be for a missing file.
- [Directory listings](domains.md#directory-listings) leave it out.
- A private `index.md` does not count as the folder's index. The folder
  shows a listing if listings are on, and returns 404 otherwise.
- A [wikilink](wikilinks.md) to it renders as unresolved text, with no link
  and no path.

[WebDAV](webdav.md) still shows every note. It requires the admin login, and a
sync client needs the whole vault.

> **Caution:** Private is not encryption. The note stays on the server as a
> plain file. Anyone with the WebDAV login, or with access to the server's
> files, can read it.

## When a change takes effect

Outpost reads only the top of each note and remembers the result until the
file's size or modification time changes. An edit applies on the next
request. A wikilink to a note picks up the change within 2 seconds, when
Outpost next reads the folder's file list.
