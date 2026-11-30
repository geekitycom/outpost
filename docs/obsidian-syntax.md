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
