# Obsidian Bases

An [Obsidian base](https://obsidian.md/help/bases) is a `.base` file: YAML that
filters the notes of a vault and shows them as views, such as a table. Outpost
renders a `.base` file as a page with one section per view, built from the notes
in the same domain folder. A view is a table, a list, or a grid of cards. The
page is HTML for browsers and Markdown for Markdown readers.

Outpost follows the
[Bases syntax](https://obsidian.md/help/bases/syntax),
[functions](https://obsidian.md/help/bases/functions), and
[views](https://obsidian.md/help/bases/views) pages of the Obsidian help. This
page lists what Outpost supports and where it differs.

## A base as a home page or folder index

`index.base` serves a folder URL, like `index.md` does. Outpost tries index
files in this order: `html`, `htm`, `md`, `opml`, `base`, `txt`, `js`. An
`index.md` in the same folder wins over `index.base`. This works at the domain
root and in any subfolder.

This `index.base` lists the notes in its folder:

```yaml
filters:
  and:
    - file.inFolder(this.file.folder)
views:
  - type: table
    name: Notes
    order:
      - file.name
      - file.mtime
    sort:
      - property: file.mtime
        direction: DESC
```

`file.inFolder()` includes subfolders, as the Obsidian help says. At the domain
root, that is every note. To list only the notes directly in the base's folder,
use `file.folder == this.file.folder`.

A base at any other name is served at its own URL, for example
`/lists/Books.base`. With `directoryListing` on, a folder listing shows `.base`
files like any other file.

## What `this` is

When you open a base directly, `this` is the base file itself. The Obsidian help
says so for a base opened in the main area. So `this.file.folder` is the folder
that holds the base, and `this.file.name` is its file name, for example
`index.base`. A base has no front matter, so `this.x` is always empty on a base
page.

In a base [embedded in a note](#embedding-a-base-in-a-note), `this` is the
note that embeds it, as in Obsidian.

## Embedding a base in a note

Write `![[Books.base]]` on a line of its own in a note, and the note shows the
base's views in place. `![[Books.base#Top rated]]` shows only the view named
`Top rated`. The name matches exactly, or else without regard to case. A view
that is not found shows as a link to the base page.

`this` is the note that embeds the base. This `Projects.base` lists the notes
in the folder of whichever note embeds it:

```yaml
filters:
  and:
    - file.inFolder(this.file.folder)
views:
  - type: table
    name: Notes
    order: [file.name]
```

`![[Projects.base]]` in `work/Plan.md` lists the notes under `work/`. The same
embed in `home/Plan.md` lists the notes under `home/`.

- A base that is not valid YAML, or not shaped like a base, shows a one-line
  error in place of the views. The rest of the note renders.
- In [raw Markdown](obsidian-syntax.md#embeds-in-raw-markdown) with
  `convertObsidianMarkdown` on, the embed becomes the views as Markdown
  tables, lists, and cards, without the base's `#` title.
- The rules of [note embeds](obsidian-syntax.md#embeds) also apply: an embed
  inside other text is a link, and a page's embeds share a 1 MB limit.

## Rows

- The rows are the Markdown notes of the domain folder that holds the base,
  including subfolders.
- Only public notes appear. A private note never appears in any view, even
  when a filter names it. See [Front matter and private notes](visibility.md).
- Names that start with `.` or `_` are never rows, as they are never served.
- A note's properties are its YAML front matter. A text value written as
  `"[[Note]]"` is a link.
- `file.tags` holds the front matter `tags` and the inline `#tags` in the body.
  Tags inside code spans and fenced code blocks do not count.
- `file.links` holds the wikilinks in the body and in the front matter.
  Standard Markdown links do not count.

## Views

Each view is a section headed by its name.

| Key | Support |
|-----|---------|
| `type` | `table`, `list`, and `cards` render as described in [View types](#view-types). Every other type, such as `map` or `kanban`, renders as a table, with a short line that says so. |
| `name` | The section heading. |
| `filters` | Combined with the base's top-level `filters`: a row must pass both. |
| `order` | The columns, in order. Without it, the only column is the file name. |
| `sort` | A list of `property` and `direction` (`ASC` or `DESC`). Some vaults write `column` for `property`; Outpost reads both. Empty values sort last. Without `sort`, rows are in file name order, A to Z. Ties also sort by file name, A to Z, then by path. See [Row order](#row-order). |
| `limit` | The most rows to show, after sorting. |
| `groupBy` | A `property` and `direction`. Rows are shown in one section per value, headed by the value. |

Outpost ignores `summaries`, `groupOrder`, `columnSize`, and map settings. A
column header is the property's `displayName` from `properties` (or the older
`display` key). Without one, it is the property name without `note.`, `file.`,
or `formula.`, and `file.name` is `Name`.

### Row order

A view without `sort` lists its rows by file name, A to Z, as Obsidian does.
With `sort`, rows that tie on every sort key are also in file name order. In a
grouped view, the same order applies inside each group. Two notes with the same
name in different folders sort by path.

A to Z ignores case and the folder, and compares the numbers in a name by value.
So `Note 1`, `Note 2`, and `Note 10` come in that order, not `Note 1`,
`Note 10`, `Note 2`.

### View types

Every view type honors `filters`, `order`, `sort`, `limit`, and `groupBy`. A
grouped list or grid shows one list or grid per group, under the group's
heading. The Obsidian help names the options in its
[List view](https://obsidian.md/help/bases/views/list) and
[Cards view](https://obsidian.md/help/bases/views/cards) pages. The help does
not give their YAML keys, so the keys below come from `.base` files that
Obsidian writes.

**Table.** One column per `order` property, one row per note.

**List.** One item per note. The first `order` property is the item's main
text, usually `file.name` as a link. The other properties follow it. Outpost
skips a property that has no value.

| Key | Values | Default |
|-----|--------|---------|
| `markers` | `bullets`, `numbers`, or `none` | `bullets` |
| `indentProperties` | `true` shows the other properties as items nested under the main text. `false` shows them on the same line. | `false` |
| `separator` | The text between properties on one line. | `, ` |

**Cards.** A grid of cards, one per note. Each card shows a cover image, then
the first `order` property as its title, then each other property with a value
as a label and its value.

| Key | Values | Default |
|-----|--------|---------|
| `image` | The property that holds the cover, such as `note.cover` or `cover`. | No cover |
| `imageFit` | `cover` crops the image to fill the cover. `contain` shows the whole image. | `cover` |
| `imageAspectRatio` | The cover's height divided by its width, such as `1.5`. | `1` |
| `cardSize` | The smallest card width, in pixels. Cards grow to fill the row. | `200` |

The `image` property can hold:

- A link or embed to an image file in the vault, such as `"[[cover.png]]"` or
  `"![[cover.png]]"`.
- A vault path to an image file, such as `attachments/cover.png`.
- An `http` or `https` URL.
- A hex color, such as `"#3a6ea5"`, which fills the cover with that color.

An image file is a `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.svg`, `.avif`, or
`.bmp` file. A card gets a blank cover when the value is empty, names a note or
a private note, or names a file that does not exist. Without `image`, cards
have no cover.

Cells show values like this:

| Value | Shown as |
|-------|----------|
| `file.name`, a file | A link to the note, showing its name without `.md`. |
| A link | A link to the file it names, or its text when it names no file. |
| A list | The items, separated by commas. |
| A date | `YYYY-MM-DD`, with `HH:mm` when the time is not midnight. |
| `true`, `false` | `✓`, or nothing. |
| Anything else | Its text. |

Outpost escapes every value. A value never adds HTML to the page.

## Filters

A filter is an expression, or a mapping with one of `and`, `or`, or `not`
holding a list of filters. `not` passes when none of its filters pass. A bare
list of filters means `and`.

Outpost fails closed. When a filter uses a function Outpost does not support,
or cannot be read, the rows it would decide are left out, and the page shows one
line that names the problem. A view never shows a row that its filter did not
pass.

## Expressions

Filters, formulas, and column names use the Bases expression language. Outpost
parses and interprets it itself. It never runs an expression as JavaScript.

- Literals: numbers, `'text'` or `"text"`, `true`, `false`, `null`, and lists
  such as `[1, 2]`.
- Properties: `note.x`, or just `x`. Use `note["x y"]` for a name with a space.
  `file.x` for file properties, `formula.x` for formulas, and `this`.
- Access: `x.y`, `x["y"]`, `list[0]`, and `list[-1]` for the last item.
- Operators, from loosest to tightest: `||`; `&&`; `==` `!=`; `<` `<=` `>` `>=`;
  `+` `-`; `*` `/` `%`; then `!` and unary `-`. This is JavaScript's order. The
  Obsidian help does not state an order.
- `==` compares values without type conversion. A link equals a file, or
  another link, when both name the same note.
- `+` adds numbers and joins text. A date plus or minus duration text, such as
  `now() - "60d"` or `date("2024-12-01") + "1M"`, is a date. A date minus a
  date is a duration.

File properties: `file.name`, `file.basename`, `file.path`, `file.folder`
(`/` at the vault root), `file.ext`, `file.size`, `file.ctime`, `file.mtime`,
`file.tags`, `file.links`, and `file.properties`.

### Supported functions

| Type | Functions |
|------|-----------|
| Global | `if()`, `date()`, `now()`, `today()`, `duration()`, `number()`, `link()`, `list()`, `file()`, `min()`, `max()`, `not()`, `empty()` |
| Any value | `isEmpty()`, `isTruthy()`, `isType()`, `toString()` |
| File | `inFolder()`, `hasTag()`, `hasLink()`, `hasProperty()`, `asLink()` |
| Text | `contains()`, `containsAll()`, `containsAny()`, `startsWith()`, `endsWith()`, `lower()`, `upper()`, `title()`, `trim()`, `replace()` (text patterns), `split()` (a text separator), `slice()`, `repeat()`, `reverse()`, and the `length` field |
| Number | `abs()`, `ceil()`, `floor()`, `round()`, `toFixed()` |
| Date | `date()`, `format()`, `time()`, and the fields `year`, `month`, `day`, `hour`, `minute`, `second`, `millisecond` |
| Duration | The fields `years`, `months`, `weeks`, `days`, `hours`, `minutes`, `seconds`, `milliseconds` |
| List | `contains()`, `containsAll()`, `containsAny()`, `filter()`, `map()`, `reduce()`, `join()`, `slice()`, `sort()`, `unique()`, `reverse()`, `flat()`, and the `length` field |
| Link | `asFile()`, `linksTo()` |
| Object | `keys()`, `values()` |

Details:

- `file.hasTag("a")` also matches nested tags such as `a/b`. Tag matching
  ignores case.
- `file.inFolder("a")` matches notes in `a` and in its subfolders.
- `file.hasLink(x)` takes a file, a link, or a name, and compares the notes they
  resolve to, as `[[wikilinks]]` resolve.
- Text `contains()`, `startsWith()`, and `endsWith()` match case.
- `format()` takes the common Moment.js tokens: `YYYY`, `YY`, `MMMM`, `MMM`,
  `MM`, `M`, `DD`, `D`, `dddd`, `ddd`, `HH`, `H`, `hh`, `h`, `mm`, `ss`, `A`,
  `a`, and `[literal text]`.
- Dates are in UTC. A date written without a time zone is read as UTC.
  `today()` is midnight UTC.
- In date arithmetic, `y` and `M` move the calendar by years and months. As a
  duration, a month is 30 days and a year is 365 days.

Not supported, so they fail closed: `file.backlinks`, `file.embeds`, regular
expressions, `html()`, `image()`, `icon()`, `random()`, `escapeHTML()`,
`date.relative()`, and summaries.

## Raw Markdown output

Send `Accept: text/markdown`, or add `?format=md` or `?format=markdown`, to get
the base as Markdown, as `text/markdown`. This is for readers that strip HTML.

```markdown
# Books

## Top rated

| Name | Score |
| --- | --- |
| [Dune](https://example.com/books/Dune.md) | 9 |
```

The title is a `#` heading, each view is a `##` heading, and each group is a
`###` heading. Each view type is written like this:

- A table is a GFM table.
- A list is a Markdown list with one `-` item per note. It is numbered only
  when `markers` is `numbers`. Markdown has no unmarked list, so
  `markers: none` also gets `-` bullets. With `indentProperties`, the other
  properties are nested `-` items. Otherwise they follow on the same line,
  between separators.
- Each card is a `###` heading that holds the title, or `####` in a group. The
  cover image follows as a Markdown image, then one `- Label: value` line per
  property. A hex color cover has no Markdown form, so it is left out.

```markdown
## Reading

- [Dune](https://example.com/books/Dune.md), 9, scifi

## Shelf

### [Dune](https://example.com/books/Dune.md)

![](https://example.com/books/dune.png)

- rating: 9
```

Links are absolute URLs on the site's origin, as in
[raw Markdown with converted wikilinks](wikilinks.md#raw-markdown-output).
Outpost never serves a base's YAML over the public site. Use
[WebDAV](webdav.md) to read or edit it.

## Errors

A `.base` file that is not valid YAML, or not shaped like a base, returns status
500. A browser gets an error page that names the problem. A raw Markdown request
gets plain text. Other pages are not affected.

## Performance

Outpost reads each note once and keeps what a base needs until the note's size
or modification time changes. On a 2,000-note vault, a base page took about
210 ms on the first request after start-up and about 27 ms after that.
