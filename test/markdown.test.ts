import { describe, it, expect } from "vitest";
import { renderMarkdownPage } from "../src/render/markdown.js";

describe("renderMarkdownPage title", () => {
  it("uses the first H1 as the page title", () => {
    const html = renderMarkdownPage("# Hello World\n\nbody", "fallback");
    expect(html).toMatch(/<title>Hello World<\/title>/);
  });

  it("falls back to the given name when there is no H1", () => {
    const html = renderMarkdownPage("## Only an H2\n\nbody", "notes");
    expect(html).toMatch(/<title>notes<\/title>/);
  });

  it("prefers the first H1 even when a lower heading precedes it", () => {
    const html = renderMarkdownPage("## sub\n\n# Real Title\n", "fallback");
    expect(html).toMatch(/<title>Real Title<\/title>/);
  });

  it("escapes HTML in the title (XSS sanity)", () => {
    const html = renderMarkdownPage("# <script>alert(1)</script>\n", "fb");
    expect(html).toContain("<title>&lt;script&gt;alert(1)&lt;/script&gt;</title>");
    expect(html).not.toContain("<title><script>");
  });
});

describe("renderMarkdownPage body", () => {
  it("renders headings, emphasis, links, lists and code", () => {
    const md = [
      "# Title",
      "",
      "A **bold** and *italic* word with `inline` code.",
      "",
      "[a link](https://example.com/page)",
      "",
      "- one",
      "- two",
      "",
      "```",
      "block code",
      "```",
    ].join("\n");
    const html = renderMarkdownPage(md, "fb");
    expect(html).toContain('<h1 id="title">Title</h1>');
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<em>italic</em>");
    expect(html).toContain("<code>inline</code>");
    expect(html).toContain('<a href="https://example.com/page">a link</a>');
    expect(html).toMatch(/<ul>\s*<li>one<\/li>\s*<li>two<\/li>\s*<\/ul>/);
    expect(html).toContain("<pre><code>block code");
  });
});

describe("renderMarkdownPage is self-contained", () => {
  it("emits no external asset references", () => {
    const html = renderMarkdownPage("# Doc\n\ntext", "fb");
    // Guard against regressions to CDN / Dave assets.
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).not.toMatch(/\/\/s3\.amazonaws\.com/);
    expect(html).not.toMatch(/fonts\.googleapis/);
    expect(html).not.toMatch(/jquery/i);
    expect(html).not.toMatch(/bootstrap/i);
    expect(html).not.toMatch(/fargo/i);
    expect(html).not.toMatch(/<script/i);
  });
});

describe("renderMarkdownPage advertises the raw Markdown", () => {
  it("builds the ?format=md href from the file name (so an index link works at /)", () => {
    const html = renderMarkdownPage("# Doc", "fb", undefined, [], "index.md");
    expect(html).toContain(
      '<link rel="alternate" type="text/markdown" href="index.md?format=md" title="Markdown">',
    );
  });

  it("URL-encodes a file name with reserved characters", () => {
    const html = renderMarkdownPage("# Doc", "fb", undefined, [], "my notes.md");
    expect(html).toContain('href="my%20notes.md?format=md"');
  });

  it("falls back to a bare query when no file name is given", () => {
    const html = renderMarkdownPage("# Doc", "fb");
    expect(html).toContain('href="?format=md"');
  });
});

describe("renderMarkdownPage heading ids", () => {
  it("gives each heading a slug id, deduped within the page", () => {
    const html = renderMarkdownPage(
      "# Intro\n\n## Set *up* & go\n\n## Intro\n\n## Intro\n",
      "fb",
    );
    expect(html).toContain('<h1 id="intro">Intro</h1>');
    expect(html).toContain('<h2 id="set-up-go">Set <em>up</em> &amp; go</h2>');
    expect(html).toContain('<h2 id="intro-1">Intro</h2>');
    expect(html).toContain('<h2 id="intro-2">Intro</h2>');
  });
});

describe("renderMarkdownPage wikilinks", () => {
  const files = [
    "index.md",
    "Note.md",
    "Folder/Note.md",
    "Folder/Other.md",
    "Q&A <draft>.md",
    "img/pic.png",
    "docs/report.pdf",
  ];
  const render = (md: string, sourcePath = "Folder/Other.md") =>
    renderMarkdownPage(md, "fb", undefined, [], "", {
      sourcePath,
      index: () => ({ files, aliases: new Map() }),
    });

  it("links to the resolved file, keeping its .md", () => {
    expect(render("See [[Note]].")).toContain(
      '<a class="wikilink" href="/Note.md">Note</a>',
    );
    expect(render("[[./Note]]")).toContain('href="/Folder/Note.md"');
  });

  it("shows the alias in place of the target", () => {
    expect(render("[[Note|the note]]")).toContain(
      '<a class="wikilink" href="/Note.md">the note</a>',
    );
  });

  it("appends the heading slug and shows Note > Heading", () => {
    expect(render("[[Note.md#Getting Started]]")).toContain(
      '<a class="wikilink" href="/Note.md#getting-started">Note &gt; Getting Started</a>',
    );
  });

  it("links a same-page heading to the id the heading got", () => {
    const html = render("## Next Steps\n\nGo to [[#Next Steps]].");
    expect(html).toContain('<h2 id="next-steps">');
    expect(html).toContain('<a class="wikilink" href="#next-steps">Next Steps</a>');
  });

  it("links a block reference to the block's id", () => {
    expect(render("[[Note#^abc123]]")).toContain(
      '<a class="wikilink" href="/Note.md#^abc123">Note &gt; ^abc123</a>',
    );
    const html = render("A paragraph. ^para-1\n\nSee [[#^para-1]] and [[#^para-1|above]].");
    expect(html).toContain('<p id="^para-1">A paragraph.</p>');
    expect(html).toContain('<a class="wikilink" href="#^para-1">^para-1</a>');
    expect(html).toContain('<a class="wikilink" href="#^para-1">above</a>');
  });

  it("takes the escaped pipe inside a table as the alias separator", () => {
    const html = render("| a |\n|---|\n| [[Note\\|alias]] |\n");
    expect(html).toContain('<td><a class="wikilink" href="/Note.md">alias</a></td>');
  });

  it("embeds images with alt text and size", () => {
    expect(render("![[pic.png]]")).toContain(
      '<img class="wikilink" src="/img/pic.png" alt="pic.png">',
    );
    expect(render("![[pic.png|300]]")).toContain(
      '<img class="wikilink" src="/img/pic.png" alt="pic.png" width="300">',
    );
    expect(render("![[pic.png|A cat|300x200]]")).toContain(
      '<img class="wikilink" src="/img/pic.png" alt="A cat" width="300" height="200">',
    );
  });

  it("renders an embedded note or file as a link", () => {
    expect(render("![[Note]]")).toContain('<a class="wikilink" href="/Note.md">Note</a>');
    expect(render("![[report.pdf]]")).toContain(
      '<a class="wikilink" href="/docs/report.pdf">report.pdf</a>',
    );
  });

  it("renders an unresolved target as a span, not a link", () => {
    const html = render("[[Nowhere|gone]] and ![[missing.png]]");
    expect(html).toContain('<span class="wikilink unresolved">gone</span>');
    expect(html).toContain('<span class="wikilink unresolved">missing.png</span>');
    expect(html).not.toContain("Nowhere");
  });

  it("leaves code spans and fenced code untouched", () => {
    const html = render("`[[Note]]`\n\n```\n[[Note]]\n```\n");
    expect(html).toContain("<code>[[Note]]</code>");
    expect(html).toContain("<pre><code>[[Note]]\n</code></pre>");
    expect(html).not.toContain("wikilink");
  });

  it("encodes the href and escapes the text of special names", () => {
    const html = render("[[Q&A <draft>]] [[Nope<script>|<b>x</b>]]");
    expect(html).toContain(
      '<a class="wikilink" href="/Q%26A%20%3Cdraft%3E.md">Q&amp;A &lt;draft&gt;</a>',
    );
    expect(html).toContain('<span class="wikilink unresolved">&lt;b&gt;x&lt;/b&gt;</span>');
    expect(html).not.toContain("<script>");
  });

  it("does not list the vault for a page without wikilinks", () => {
    let listed = false;
    renderMarkdownPage("# Plain [link](x)", "fb", undefined, [], "", {
      sourcePath: "a.md",
      index: () => {
        listed = true;
        return { files: [], aliases: new Map() };
      },
    });
    expect(listed).toBe(false);
  });
});
