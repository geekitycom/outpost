# Obsidian wikilinks

Outpost renders Obsidian-style `[[wikilinks]]` in Markdown pages, so a vault
synced into a domain folder (for example over WebDAV) publishes with working
links. This is always on. `[[` has no other meaning in Markdown. The raw
source (`?format=md`) keeps its wikilinks unless you turn on
[raw Markdown conversion](#raw-markdown-output). Wikilinks inside code spans
and fenced code blocks stay literal.

## Syntax

| You write                     | Outpost renders                                         |
|-------------------------------|---------------------------------------------------------|
| `[[Note]]`                    | A link to the note, showing `Note`.                     |
| `[[Note\|text]]`              | A link showing `text`.                                  |
| `[[Note#Heading]]`            | A link to that heading, showing `Note > Heading`.       |
| `[[#Heading]]`                | A link to a heading on the same page.                   |
| `[[Note#^block]]`             | A link to that [block](obsidian-syntax.md#block-ids), showing `Note > ^block`. |
| `[[folder/Note]]`             | A link to a note in that folder.                        |
| `[[/Note]]`                   | A link to `Note` at the vault root only.                |
| `[[./Note]]`, `[[../Note]]`   | A link relative to the current page's folder.           |
| `[[Note.md]]`, `[[file.pdf]]` | A link to the file with that exact name.                |
| `![[image.png]]`              | An inline image.                                        |
| `![[image.png\|300]]`         | An image 300 pixels wide. `300x200` sets the height too. |
| `![[image.png\|A cat\|300]]`  | An image with alt text `A cat`, 300 pixels wide.        |
| `![[Note]]`                   | The note's content in place. See [Embeds](obsidian-syntax.md#embeds). |

In a table, write the separator as `\|`, as Obsidian does.

Images are files ending in `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.svg`,
`.avif`, or `.bmp`. Notes and bases embed their content. An embed of any other
file renders as a link.

A link renders as `<a class="wikilink">` whose `href` is the file's path on the
site, with the `.md` extension kept. A target that matches no file renders as
`<span class="wikilink unresolved">` with the same text, so a missing note
never becomes a link to a 404 page. A [private note](visibility.md) is not a
target, so a link to it also renders as unresolved.

## Which file a link opens

The vault is the domain folder that contains the page. A link never resolves
to a file in another folder of the cascade. Outpost considers every file the
site serves. Names that start with `.` or `_` (such as `.obsidian/`) and
`config.json` are skipped.

Outpost follows Obsidian's rules:

1. Names match without regard to case or Unicode normalization.
2. A target that starts with `/` must name a path from the vault root. A
   target that starts with `./` or `../` must name a path from the current
   page's folder, and it cannot leave the vault.
3. Otherwise, a path from the vault root wins.
4. Otherwise, any file whose path ends with the target matches, on a whole
   folder boundary. `[[folder/Note]]` matches `a/folder/Note.md` but not
   `afolder/Note.md`.
5. Otherwise, a note whose [aliases](#aliases) include the target matches.

Steps 2 to 4 try the target as written first, then with `.md` added.

When step 4 or step 5 finds several files, Outpost picks in this order:

1. The file that shares the most leading folders with the current page.
2. The file in the fewest folders.
3. The first in alphabetical order of its full path.

Obsidian does not publish its tie-break. This order matches what Obsidian was
seen to do. From `y/Source.md`, `[[Dup]]` opens `y/z/Dup.md` rather than
`x/Dup.md`. Step 3 still means a root note wins: from `Folder/B.md`, `[[A]]`
opens the root `A.md` even when `Folder/A.md` exists.

Outpost reads the folder's file list when a page with a wikilink is rendered,
and reuses it for 2 seconds. A note synced a moment ago resolves on the next
page view.

## Aliases

A note can list other names in its `aliases` property, as Obsidian allows.
`[[Alias]]` then links to that note.

```yaml
---
aliases:
  - Ada
  - The Countess
---
```

- The value can be a YAML list or a single string. Outpost also reads `alias`.
- Aliases match without regard to case or Unicode normalization.
- A path or file name match always wins over an alias.
- When several notes claim an alias, the tie-break above picks one.
- A [private note's](visibility.md) aliases are ignored.
- The link text stays as written: `[[Ada]]` shows `Ada`.

Outpost reads aliases from the same cached read of each note's front matter
that decides whether the note is private.

## Headings

Every rendered heading gets an `id`, and a `#Heading` link points at the same
`id`. The `id` is the heading's text in lowercase, with characters other than
letters, digits, spaces, and hyphens removed, and spaces replaced by `-`. A
repeated heading gets `-1`, `-2`, and so on. A link always points at the first
heading with that text.

Obsidian matches headings by their text with formatting removed. Outpost's
`id` approximates this. Two headings that differ only in punctuation get the
`id`s `x` and `x-1`, and a link to either one opens the first.

## Raw Markdown output

Other Markdown tools do not understand wikilinks. A reader such as
[mdbrowse](https://md.geekity.com) or BonBon fetches a note's raw Markdown and
follows standard Markdown links. To give such tools working links, turn on
[`convertObsidianMarkdown`](obsidian-syntax.md#raw-markdown-output). With the
setting on, the raw Markdown response has each wikilink replaced:

| You write | The raw Markdown has |
|-----------|----------------------|
| `[[Note]]` | `[Note](https://notes.example.com/Note.md)` |
| `[[Note\|text]]` | `[text](https://notes.example.com/Note.md)` |
| `[[Note#My Heading]]` | `[Note \> My Heading](https://notes.example.com/Note.md#my-heading)` |
| `[[#Headings]]` | `[Headings](#headings)` |
| `![[cat.png\|A cat\|300]]` | `![A cat](https://notes.example.com/cat.png)` |
| `See ![[Note]] here.` | `See [Note](https://notes.example.com/Note.md) here.` An embed on its own lines is [replaced by the note](obsidian-syntax.md#embeds-in-raw-markdown). |
| `[[Missing]]`, or a link to a private note | `Missing` |

- The link text is the text the HTML page shows. Outpost puts a backslash
  before `\`, `` ` ``, `*`, `_`, `[`, `]`, `<`, `>`, and `|` in it, so the text
  cannot start other Markdown syntax.
- The URL is absolute. It is the same path and `#` fragment the HTML page
  links to, after the site's origin. Outpost also encodes `(` and `)` as `%28`
  and `%29`, so they cannot end the link early.
- The origin is the scheme and the `Host` header of the request. If
  `TRUST_FORWARDED_HEADERS` is on, `X-Forwarded-Proto` sets the scheme, and
  `X-Forwarded-Host` is used when `Host` is missing. Behind Caddy, the URLs use
  `https`.
- An image embed loses its size. Markdown has no syntax for it.
- A wikilink that resolves to no file, or to a [private note](visibility.md),
  becomes its text with no link.

## Not supported

- An embed inside other text renders as a link. See
  [Embeds](obsidian-syntax.md#embeds).
- Wikilinks in OPML outlines.
