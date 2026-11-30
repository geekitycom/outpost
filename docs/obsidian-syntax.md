# Obsidian syntax

Outpost renders the Markdown syntax that Obsidian adds, so a note looks on the
site much as it does in Obsidian's Reading view. Links have their own page,
[Obsidian wikilinks](wikilinks.md). This page covers the rest.

Syntax inside code spans, fenced code blocks, and indented code blocks is
never changed. It shows as written.

## Comments

Obsidian comments are private notes to yourself. Outpost removes them from
every response: the HTML page and the raw Markdown alike. No setting turns
this off.

| You write | The site shows |
|-----------|----------------|
| `Visible %%secret%% text.` | `Visible  text.` |
| A line that starts with `%%`, more lines, then `%%` | Nothing for the whole block, even across paragraphs. |
| `%%` with no closing `%%` | Nothing from there to the end of the note. |

A comment starts at a `%%` outside code and ends at the next `%%`, wherever
that is. A comment that never closes hides the rest of the note, as it does in
Obsidian's Reading view. Front matter is not searched for comments.

Because comments are removed, the raw Markdown of a note with a comment is not
byte for byte the same as the file. Every other byte is kept, including line
endings.

## Highlights

`==text==` renders as `<mark>text</mark>`. The shipped `markdown.css` gives
it a yellow background. A colored highlight such as `==🔴text==` renders the
same way, with the emoji kept as text. Outpost does not map emoji to colors.

## Block ids

A block id marks a paragraph or list item so that a link can point at it.
Write a space, `^`, and the id at the end of the block's last line. An id is
Latin letters, digits, and dashes.

```markdown
Outpost serves the vault as it is. ^serving

- First item ^first
```

The marker does not show on the page. The block gets the HTML `id` `^serving`,
the same text as the marker. `[[Note#^serving]]` links to
`/Note.md#^serving`, and `[[#^serving]]` links to the block on the same page.
A heading's `id` never contains `^`, so a block id cannot clash with one.

A marker on its own line after a table, a quote, or another block is not
supported. It shows as text.

## Callouts

A blockquote whose first line is `[!type]` renders as a callout:

```markdown
> [!warning] Back up first
> The sync replaces files on the server.
```

```html
<div class="callout" data-callout="warning">
  <div class="callout-title">Back up first</div>
  <div class="callout-content"><p>The sync replaces files on the server.</p></div>
</div>
```

- `data-callout` is the type in lowercase. Any type works.
- Without a title, the title is the type with a capital first letter, such as
  `Warning`.
- `[!type]-` renders a `<details>` element that starts closed, and `[!type]+`
  one that starts open. The title is its `<summary class="callout-title">`.
- Callouts can nest: `> > [!note]` inside a callout.
- Every line of a callout must start with `>`.

The shipped `markdown.css` colors callouts by type: `note` and `info` blue,
`tip` and `success` green, `warning` and `question` yellow, `danger` and
`bug` red, and `quote` and `example` grey. Obsidian's aliases of these types,
such as `caution` and `error`, get the same colors. Other types are blue.

## Raw Markdown output

A note's raw Markdown (`?format=md`, `?format=markdown`, or
`Accept: text/markdown`) keeps its Obsidian syntax by default, without its
comments. Readers such as BonBon and [mdbrowse](https://md.geekity.com) do not
understand that syntax. To serve them standard Markdown, set
`"convertObsidianMarkdown": true` in `config.json`, or select **Convert
Obsidian syntax to standard Markdown in raw Markdown** on the
[admin page](admin.md). The key
[merges down the cascade](configuration.md#how-settings-merge). The default is
`false`.

With the setting on, Outpost rewrites the syntax in the response:

| You write | The raw Markdown has |
|-----------|----------------------|
| `[[Note]]` and other wikilinks | A Markdown link with an absolute URL; see [Raw Markdown output](wikilinks.md#raw-markdown-output) for every form. |
| `==text==` | `**text**` |
| `> [!warning]- Back up first` | `> **Back up first**`, so the callout is a plain blockquote. |
| `> [!tip]` | `> **Tip**` |
| `Some text. ^serving` | `Some text.` |

Every other byte of the file is unchanged, including front matter, code spans,
code blocks, and line endings. The `Content-Type` is still `text/markdown`.
