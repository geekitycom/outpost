import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createApp } from "../src/app.js";
import type { Config } from "../src/config.js";
import { MAX_EMBED_BYTES } from "../src/render/embeds.js";

let tmp: string;
let config: Config;

function put(rel: string, content: string | object): void {
  const file = join(config.domainsDir, "vault.test", rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
}

function get(path: string, headers: Record<string, string> = {}): Promise<Response> {
  return createApp(config).fetch(
    new Request(`http://internal${path}`, { headers: { Host: "vault.test", ...headers } }),
  );
}

/** The HTML page for `source` served as `/Host.md` (or `path`). */
async function html(source: string, path = "Host.md"): Promise<string> {
  put(path, source);
  const res = await get(`/${path}`);
  expect(res.status).toBe(200);
  return res.text();
}

/** The raw Markdown for `source` served as `/Host.md`, as BonBon asks for it. */
async function raw(source: string, path = "Host.md"): Promise<string> {
  put(path, source);
  const res = await get(`/${path}`, { Accept: "text/markdown, text/x-opml" });
  expect(res.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
  return res.text();
}

/** The `<main>` of a page, so assertions skip the template around it. */
function main(page: string): string {
  return /<main[^>]*>([\s\S]*)<\/main>/.exec(page)?.[1] ?? page;
}

const NOTE = [
  "---",
  "tags: [hidden-front-matter]",
  "---",
  "# Note Title",
  "",
  "Intro %%private remark%% text.",
  "",
  "## Section",
  "",
  "Section text.",
  "",
  "### Sub",
  "",
  "Sub text.",
  "",
  "## Next",
  "",
  "Next text.",
  "",
  "A paragraph. ^para",
  "",
  "- item one ^item",
  "  - child of one",
  "- item two",
  "",
].join("\n");

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "outpost-embeds-"));
  config = {
    port: 3000,
    host: "127.0.0.1",
    domainsDir: join(tmp, "domains"),
    defaultDomain: "default",
    exampleDir: resolve(__dirname, "..", "domains.example"),
    trustForwardedHeaders: true,
    indexFilename: "index",
    defaultType: "text/html",
  };
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  put("Note.md", NOTE);
  put("pic.png", "png");
});
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("note embeds in HTML", () => {
  it("embeds the whole note without front matter or comments", async () => {
    const page = main(await html("Before.\n\n![[Note]]\n\nAfter.\n"));
    expect(page).toContain(
      '<div class="embed" data-embed-src="/Note.md">\n' +
        '<div class="embed-title"><a class="wikilink" href="/Note.md">Note</a></div>\n' +
        '<h1 id="note-title">Note Title</h1>',
    );
    expect(page).toContain("<p>Intro  text.</p>");
    expect(page).toContain("Next text.");
    expect(page).not.toMatch(/private remark|hidden-front-matter|%%/);
    expect(page).not.toMatch(/<p>\s*<div/);
    expect(page.indexOf("Before.")).toBeLessThan(page.indexOf("Note Title"));
    expect(page.indexOf("Next text.")).toBeLessThan(page.indexOf("After."));
  });

  it("embeds a heading's section, subheadings included, up to the next heading of its level", async () => {
    const page = main(await html("![[Note#Section]]\n"));
    expect(page).toContain('data-embed-src="/Note.md#section"');
    expect(page).toContain('<a class="wikilink" href="/Note.md#section">Note &gt; Section</a>');
    expect(page).toContain('<h2 id="section">Section</h2>');
    expect(page).toContain("Section text.");
    expect(page).toContain('<h3 id="sub">Sub</h3>');
    expect(page).toContain("Sub text.");
    expect(page).not.toMatch(/Next text|Intro|Note Title/);
  });

  it("embeds the paragraph or the list item, with its children, that carries a block id", async () => {
    const para = main(await html("![[Note#^para]]\n"));
    expect(para).toContain('<p id="^para">A paragraph.</p>');
    expect(para).not.toMatch(/Next text|item one/);

    const item = main(await html("![[Note#^item]]\n"));
    expect(item).toContain('<li id="^item">item one');
    expect(item).toContain("child of one");
    expect(item).not.toMatch(/item two|A paragraph/);
  });

  it("renders a missing heading or block as a link to the note", async () => {
    const page = main(await html("![[Note#Nowhere]]\n\n![[Note#^gone]]\n"));
    expect(page).toContain('<p><a class="wikilink" href="/Note.md#nowhere">Note &gt; Nowhere</a></p>');
    expect(page).toContain('<p><a class="wikilink" href="/Note.md#^gone">Note &gt; ^gone</a></p>');
    expect(page).not.toContain('class="embed"');
  });

  it("renders a private or missing target like an unresolved wikilink", async () => {
    put("Secret.md", "---\nprivate: true\n---\nTop secret content.\n");
    const page = main(await html("![[Secret]]\n\n![[Missing]]\n"));
    expect(page).toContain('<p><span class="wikilink unresolved">Secret</span></p>');
    expect(page).toContain('<p><span class="wikilink unresolved">Missing</span></p>');
    expect(page).not.toMatch(/Top secret|Secret\.md/);
  });

  it("renders an embed inside other text as a link", async () => {
    const page = main(await html("See ![[Note]] here.\n"));
    expect(page).toContain('<p>See <a class="wikilink" href="/Note.md">Note</a> here.</p>');
    expect(page).not.toContain('class="embed"');
  });

  it("renders embeds on consecutive lines as separate block embeds", async () => {
    put("Other.md", "Other body.\n");
    const page = main(await html("![[Note#^para]]\n![[Other]]\n"));
    expect(page.match(/<div class="embed"/g)).toHaveLength(2);
    expect(page).toContain("Other body.");
  });

  it("keeps image embeds as images", async () => {
    const page = main(await html("![[pic.png]]\n\n![[pic.png|A cat|300]]\n"));
    expect(page).toContain('<p><img class="wikilink" src="/pic.png" alt="pic.png"></p>');
    expect(page).toContain('<img class="wikilink" src="/pic.png" alt="A cat" width="300">');
    expect(page).not.toContain('class="embed"');
  });

  it("resolves the embedded note's wikilinks from its own folder", async () => {
    put("sub/Inner.md", "## Local\n\n[[./Sibling]] [[Dup]] [[#Local]]\n");
    put("sub/Sibling.md", "x");
    put("sub/Dup.md", "x");
    put("other/Dup.md", "x");
    const page = main(await html("![[sub/Inner]]\n\n[[Dup]]\n"));
    const embed = /<div class="embed"[\s\S]*<\/div>\n/.exec(page)?.[0] ?? "";
    expect(embed).toContain('<a class="wikilink" href="/sub/Sibling.md">./Sibling</a>');
    expect(embed).toContain('<a class="wikilink" href="/sub/Dup.md">Dup</a>');
    expect(embed).toContain('<a class="wikilink" href="/sub/Inner.md#local">Local</a>');
    // The host's own [[Dup]] resolves from the vault root.
    expect(page).toContain('<p><a class="wikilink" href="/other/Dup.md">Dup</a></p>');
  });

  it("dedupes heading ids across the page and its embeds", async () => {
    const page = main(await html("## Section\n\n![[Note#Section]]\n"));
    expect(page).toContain('<h2 id="section">Section</h2>');
    expect(page).toContain('<h2 id="section-1">Section</h2>');

    const blocks = main(await html("![[Note#^para]]\n\n![[Note#^para]]\n"));
    expect(blocks).toContain('<p id="^para">A paragraph.</p>');
    expect(blocks).toContain('<p id="^para-1">A paragraph.</p>');
  });

  it("renders a cycle as a link where it closes", async () => {
    put("Host.md", "Self.\n\n![[Host]]\n");
    put("B.md", "B body.\n\n![[A]]\n");
    const page = main(await html("A body.\n\n![[B]]\n", "A.md"));
    expect(page).toContain("B body.");
    expect(page).toContain('<p><a class="wikilink" href="/A.md">A</a></p>');
    expect(page.match(/A body\./g)).toHaveLength(1);

    const self = main(await html("Self.\n\n![[Host]]\n"));
    expect(self).toContain('<p><a class="wikilink" href="/Host.md">Host</a></p>');
  });

  it("nests embeds four deep, then links", async () => {
    for (let n = 1; n <= 6; n++) put(`N${n}.md`, `Level ${n}.\n\n![[N${n + 1}]]\n`);
    const page = main(await html("Level 1.\n\n![[N2]]\n", "N1.md"));
    for (let n = 2; n <= 5; n++) expect(page).toContain(`Level ${n}.`);
    expect(page).not.toContain("Level 6.");
    expect(page).toContain('<p><a class="wikilink" href="/N6.md">N6</a></p>');
  });

  it("stops embedding once the page's embedded bytes are spent", async () => {
    const big = "word ".repeat(Math.ceil((MAX_EMBED_BYTES * 0.6) / 5));
    put("Big.md", `${big}\n`);
    put("Big2.md", `${big}\n`);
    const page = main(await html("![[Big]]\n\n![[Big2]]\n"));
    expect(page.match(/<div class="embed"/g)).toHaveLength(1);
    expect(page).toContain('<p><a class="wikilink" href="/Big2.md">Big2</a></p>');
  });
});

const FOLDER_BASE = `
filters:
  and:
    - file.inFolder(this.file.folder)
    - file.ext == "md"
views:
  - type: table
    name: Notes
    order: [file.name]
    sort:
      - property: file.name
        direction: ASC
  - type: table
    name: Second
    order: [file.name]
`;

describe("base embeds", () => {
  beforeEach(() => {
    put("bases/Folder.base", FOLDER_BASE);
    put("projects/Alpha.md", "a");
    put("projects/Beta.md", "b");
    put("elsewhere/Gamma.md", "c");
  });

  it("sets this to the embedding note, so a folder filter lists its folder", async () => {
    const page = main(await html("![[Folder.base]]\n", "projects/Host.md"));
    expect(page).toContain('<div class="embed" data-embed-src="/bases/Folder.base">');
    const notes = /<h2>Notes<\/h2>[\s\S]*?<\/section>/.exec(page)?.[0] ?? "";
    expect([...notes.matchAll(/<a href="[^"]*">([^<]*)<\/a>/g)].map((m) => m[1])).toEqual([
      "Alpha",
      "Beta",
      "Host",
    ]);
    expect(page).toContain("<h2>Second</h2>");
  });

  it("shows only the named view", async () => {
    const page = main(await html("![[Folder.base#Second]]\n", "projects/Host.md"));
    expect(page).toContain("<h2>Second</h2>");
    expect(page).not.toContain("<h2>Notes</h2>");
    const missing = main(await html("![[Folder.base#Nope]]\n", "projects/Host.md"));
    expect(missing).toContain('<p><a class="wikilink" href="/bases/Folder.base#nope">Folder.base &gt; Nope</a></p>');
  });

  it("shows a malformed base as a one-line error and renders the rest of the page", async () => {
    put("Broken.base", "views: [unclosed\n");
    const page = main(await html("![[Broken.base]]\n\nStill here.\n"));
    expect(page).toMatch(/<p class="base-error" role="alert">Could not read Broken\.base: [^<]+<\/p>/);
    expect(page).toContain("Still here.");
  });
});

describe("embeds in raw Markdown", () => {
  beforeEach(() => put("config.json", { convertObsidianMarkdown: true }));

  it("puts the embedded Markdown in place of the embed, converted", async () => {
    put("sub/Inner.md", "---\ntitle: Inner\n---\nInner ==bright== %%hidden%%text with [[./Sibling]].\n");
    put("sub/Sibling.md", "x");
    expect(await raw("# Host\n\n![[sub/Inner]]\n\nAfter.\n")).toBe(
      "# Host\n\nInner **bright** text with [./Sibling](http://vault.test/sub/Sibling.md).\n\nAfter.\n",
    );
  });

  it("embeds a heading section and a block", async () => {
    expect(await raw("![[Note#Section]]\n")).toBe(
      "## Section\n\nSection text.\n\n### Sub\n\nSub text.\n",
    );
    expect(await raw("![[Note#^item]]\n")).toBe("- item one\n  - child of one\n");
  });

  it("renders inline, missing, private, and nested-in-a-quote embeds as links or text", async () => {
    put("Secret.md", "---\nprivate: true\n---\nTop secret content.\n");
    const out = await raw("See ![[Note]] here.\n\n![[Secret]]\n\n![[Note#Nowhere]]\n\n> ![[Note]]\n");
    expect(out).toBe(
      "See [Note](http://vault.test/Note.md) here.\n\nSecret\n\n" +
        "[Note \\> Nowhere](http://vault.test/Note.md#nowhere)\n\n> [Note](http://vault.test/Note.md)\n",
    );
  });

  it("renders a cycle as a link", async () => {
    put("A.md", "A body.\n\n![[B]]\n");
    put("B.md", "B body.\n\n![[A]]\n");
    expect(await raw("A body.\n\n![[B]]\n", "A.md")).toBe(
      "A body.\n\nB body.\n\n[A](http://vault.test/A.md)\n",
    );
  });

  it("embeds a base as its Markdown tables", async () => {
    put("bases/Folder.base", FOLDER_BASE);
    put("projects/Alpha.md", "a");
    const out = await raw("![[Folder.base#Notes]]\n", "projects/Host.md");
    expect(out).toBe(
      "## Notes\n\n| Name |\n| --- |\n" +
        "| [Alpha](http://vault.test/projects/Alpha.md) |\n" +
        "| [Host](http://vault.test/projects/Host.md) |\n",
    );
  });

  it("leaves embeds as written when convertObsidianMarkdown is off", async () => {
    put("config.json", {});
    expect(await raw("![[Note]] %%x%%\n\n![[Note#^para]]\n")).toBe("![[Note]] \n\n![[Note#^para]]\n");
  });
});
