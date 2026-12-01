import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createApp } from "../src/app.js";
import type { Config } from "../src/config.js";
import { parseBase } from "../src/bases/base.js";

let tmp: string;
let domainsDir: string;
let config: Config;

function put(rel: string, content: string | object): void {
  const file = join(domainsDir, "vault.test", rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
}

async function fetchText(path: string, headers: Record<string, string> = {}): Promise<string> {
  const res = await createApp(config).fetch(
    new Request(`http://internal${path}`, { headers: { Host: "vault.test", ...headers } }),
  );
  expect(res.status).toBe(200);
  return res.text();
}

const raw = (path: string) => fetchText(path, { Accept: "text/markdown, text/x-opml" });

/** The HTML of the view headed `name`, up to the end of its section. */
async function section(path: string, name: string): Promise<string> {
  const page = await fetchText(path);
  const start = page.indexOf(`<h2>${name}</h2>`);
  expect(start).toBeGreaterThanOrEqual(0);
  return page.slice(start, page.indexOf("</section>", start));
}

/** The raw Markdown of the view headed `name`, up to the next view. */
async function rawSection(path: string, name: string): Promise<string> {
  const text = await raw(path);
  const start = text.indexOf(`## ${name}\n`);
  expect(start).toBeGreaterThanOrEqual(0);
  const next = text.indexOf("\n## ", start + 1);
  return text.slice(start, next < 0 ? undefined : next + 1);
}

function base(views: string): string {
  return `filters: 'file.inFolder("books")'\nviews:\n${views}`;
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "outpost-base-views-"));
  domainsDir = join(tmp, "domains");
  config = {
    port: 3000,
    host: "127.0.0.1",
    domainsDir,
    defaultDomain: "default",
    exampleDir: resolve(__dirname, "..", "domains.example"),
    trustForwardedHeaders: true,
    indexFilename: "index",
    defaultType: "text/html",
  };
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  put("books/Dune.md", '---\nrating: 9\ngenre: scifi\nauthor: "[[Frank Herbert]]"\ncover: "[[dune.png]]"\n---\n');
  put("books/Neuromancer.md", "---\nrating: 8\ngenre: scifi\ncover: books/covers/neuro.png\n---\n");
  put("books/Emma.md", "---\nrating: 7\ngenre: classic\ncover: https://example.com/emma.jpg\n---\n");
  put("books/Ulysses.md", '---\ngenre: classic\ncover: "[[Secret]]"\n---\n');
  put("books/Walden.md", '---\ngenre: classic\ncover: "![[dune.png]]"\nshade: "#3a6ea5"\n---\n');
  put("books/dune.png", "png");
  put("books/covers/neuro.png", "png");
  put("people/Frank Herbert.md", "# Frank\n");
  put("Secret.md", "---\nprivate: true\n---\n");
});
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const SORTED = "    sort:\n      - property: rating\n        direction: DESC\n";

describe("list views", () => {
  it("shows bullets with the other properties inline after a comma by default", async () => {
    put("b.base", base(`  - type: list\n    name: L\n    order: [file.name, rating, author]\n${SORTED}`));
    const html = await section("/b.base", "L");
    expect(html).not.toContain("Shown as a table");
    const sep = '<span class="base-list-separator">, </span>';
    expect(html).toContain(
      `<ul class="base-list">\n<li><a href="/books/Dune.md">Dune</a>${sep}9${sep}<a href="/people/Frank%20Herbert.md">Frank Herbert</a></li>\n` +
        `<li><a href="/books/Neuromancer.md">Neuromancer</a>${sep}8</li>\n`,
    );
    expect(await rawSection("/b.base", "L")).toBe(
      "## L\n\n" +
        "- [Dune](http://vault.test/books/Dune.md), 9, [Frank Herbert](http://vault.test/people/Frank%20Herbert.md)\n" +
        "- [Neuromancer](http://vault.test/books/Neuromancer.md), 8\n" +
        "- [Emma](http://vault.test/books/Emma.md), 7\n" +
        "- [Ulysses](http://vault.test/books/Ulysses.md)\n" +
        "- [Walden](http://vault.test/books/Walden.md)\n",
    );
  });

  it("numbers items and nests properties with indentProperties", async () => {
    put(
      "b.base",
      base(`  - type: list\n    name: L\n    markers: numbers\n    indentProperties: true\n    order: [file.name, rating, genre]\n${SORTED}    limit: 2\n`),
    );
    const html = await section("/b.base", "L");
    expect(html).toContain(
      '<ol class="base-list">\n<li><a href="/books/Dune.md">Dune</a><ul><li>9</li><li>scifi</li></ul></li>\n' +
        '<li><a href="/books/Neuromancer.md">Neuromancer</a><ul><li>8</li><li>scifi</li></ul></li>\n</ol>',
    );
    expect(await rawSection("/b.base", "L")).toBe(
      "## L\n\n" +
        "1. [Dune](http://vault.test/books/Dune.md)\n   - 9\n   - scifi\n" +
        "2. [Neuromancer](http://vault.test/books/Neuromancer.md)\n   - 8\n   - scifi\n",
    );
  });

  it("draws unmarked items with a custom separator", async () => {
    put("b.base", base(`  - type: list\n    name: L\n    markers: none\n    separator: " | "\n    order: [file.name, rating]\n${SORTED}    limit: 1\n`));
    const html = await section("/b.base", "L");
    expect(html).toContain(
      '<ul class="base-list base-list-plain">\n<li><a href="/books/Dune.md">Dune</a><span class="base-list-separator"> | </span>9</li>',
    );
    // Markdown has no unmarked list, so the raw form keeps bullets.
    expect(await rawSection("/b.base", "L")).toBe("## L\n\n- [Dune](http://vault.test/books/Dune.md) \\| 9\n");
  });

  it("writes a list view with no options as one bullet line per note in raw Markdown", async () => {
    put("b.base", base("  - type: list\n    name: L\n"));
    expect(await rawSection("/b.base", "L")).toBe(
      "## L\n\n" +
        "- [Dune](http://vault.test/books/Dune.md)\n" +
        "- [Emma](http://vault.test/books/Emma.md)\n" +
        "- [Neuromancer](http://vault.test/books/Neuromancer.md)\n" +
        "- [Ulysses](http://vault.test/books/Ulysses.md)\n" +
        "- [Walden](http://vault.test/books/Walden.md)\n",
    );
  });

  it("groups items into one list per value", async () => {
    put(
      "b.base",
      base(`  - type: list\n    name: L\n    order: [file.name]\n    groupBy:\n      property: genre\n      direction: ASC\n${SORTED}`),
    );
    const html = await section("/b.base", "L");
    expect([...html.matchAll(/<h3>([^<]*)<\/h3>\n<ul/g)].map((m) => m[1])).toEqual(["classic", "scifi"]);
    expect(await rawSection("/b.base", "L")).toContain(
      "### scifi\n\n- [Dune](http://vault.test/books/Dune.md)\n- [Neuromancer](http://vault.test/books/Neuromancer.md)\n",
    );
  });

  it("says when no notes match", async () => {
    put("b.base", base("  - type: list\n    name: L\n    filters: 'rating > 100'\n"));
    expect(await section("/b.base", "L")).toContain('<p class="base-empty">No notes match.</p>');
  });
});

describe("cards views", () => {
  const CARDS = base(
    "  - type: cards\n    name: C\n    order: [file.name, rating, genre]\n    image: note.cover\n" +
      "    imageFit: contain\n    imageAspectRatio: 1.5\n    cardSize: 160\n" +
      "    sort:\n      - property: file.name\n        direction: ASC\n",
  );

  it("draws a grid of cards with the documented options and labeled properties", async () => {
    put("b.base", CARDS);
    const html = await section("/b.base", "C");
    expect(html).not.toContain("Shown as a table");
    expect(html).toContain(
      '<div class="base-cards" style="--base-card-size: 160px; --base-card-aspect: 1 / 1.5; --base-card-fit: contain">',
    );
    expect(html).toContain(
      '<article class="base-card"><div class="base-card-cover"><img src="/books/dune.png" alt="" loading="lazy"></div>' +
        '<div class="base-card-body"><div class="base-card-title"><a href="/books/Dune.md">Dune</a></div>' +
        "<dl><div><dt>rating</dt><dd>9</dd></div><div><dt>genre</dt><dd>scifi</dd></div></dl></div></article>",
    );
  });

  it("takes the image from a wikilink, an embed, a vault path, or a URL", async () => {
    put("b.base", CARDS);
    const html = await section("/b.base", "C");
    const srcs = [...html.matchAll(/<div class="base-card-title"><a [^>]*>([^<]*)<\/a>|<img src="([^"]*)"/g)].map(
      (m) => m[1] ?? m[2],
    );
    // Ulysses links a private note: never an image. Every card still shows.
    expect(srcs).toEqual([
      "/books/dune.png",
      "Dune",
      "https://example.com/emma.jpg",
      "Emma",
      "/books/covers/neuro.png",
      "Neuromancer",
      "Ulysses",
      "/books/dune.png",
      "Walden",
    ]);
    expect(html).not.toContain("Secret");
  });

  it("draws a blank cover for a missing image and a hex color as a plain cover", async () => {
    put("Shade.base", base("  - type: cards\n    name: C\n    image: shade\n"));
    const html = await section("/Shade.base", "C");
    expect(html).not.toContain("<img");
    expect(html.match(/<div class="base-card-cover"><\/div>/g)).toHaveLength(4);
    expect(html).toContain('<div class="base-card-cover" style="background-color: #3a6ea5"></div>');
    expect(html).toContain('<div class="base-cards" style="--base-card-size: 200px; --base-card-aspect: 1 / 1; --base-card-fit: cover">');
  });

  it("writes each card as a heading, an image, and label lines in raw Markdown", async () => {
    put("b.base", CARDS);
    const text = await rawSection("/b.base", "C");
    expect(text).toContain(
      "### [Dune](http://vault.test/books/Dune.md)\n\n![](http://vault.test/books/dune.png)\n\n- rating: 9\n- genre: scifi\n\n" +
        "### [Emma](http://vault.test/books/Emma.md)\n\n![](https://example.com/emma.jpg)\n\n- rating: 7\n- genre: classic\n\n",
    );
    expect(text).toContain("### [Ulysses](http://vault.test/books/Ulysses.md)\n\n- genre: classic\n\n");
  });
});

describe("list and cards in a base embed", () => {
  it("draws the named list view inside a note, in HTML and raw Markdown", async () => {
    put("config.json", { convertObsidianMarkdown: true });
    put(
      "Books.base",
      base(`  - type: table\n    name: Table\n  - type: list\n    name: ListView\n    order: [file.name, rating]\n${SORTED}    limit: 1\n`),
    );
    put("Home.md", "# Home\n\n![[Books.base#ListView]]\n");
    const page = await fetchText("/Home.md");
    expect(page).toContain(
      '<ul class="base-list">\n<li><a href="/books/Dune.md">Dune</a><span class="base-list-separator">, </span>9</li>\n</ul>',
    );
    expect(page).not.toContain("<h2>Table</h2>");
    expect(await raw("/Home.md")).toContain("- [Dune](http://vault.test/books/Dune.md), 9\n");
  });
});

describe("default order", () => {
  beforeEach(() => {
    put("order/b/Apple.md", "---\nrank: 1\n---\n");
    put("order/a/Banana.md", "---\nrank: 1\n---\n");
    put("order/Note 10.md", "---\nrank: 2\n---\n");
    put("order/Note 2.md", "---\nrank: 2\n---\n");
    put("order/note 1.md", "---\nrank: 2\n---\n");
  });
  const names = (html: string) => [...html.matchAll(/<li><a [^>]*>([^<]*)<\/a>/g)].map((m) => m[1]);

  it("orders an unsorted view by file name, A to Z, numbers by value, ignoring case and folder", async () => {
    put("o.base", "filters: 'file.inFolder(\"order\")'\nviews:\n  - type: list\n    name: L\n");
    expect(names(await section("/o.base", "L"))).toEqual(["Apple", "Banana", "note 1", "Note 2", "Note 10"]);
    expect(await raw("/o.base")).toContain(
      "- [Apple](http://vault.test/order/b/Apple.md)\n- [Banana](http://vault.test/order/a/Banana.md)\n",
    );
  });

  it("breaks sort ties by file name, inside each group too", async () => {
    put(
      "o.base",
      "filters: 'file.inFolder(\"order\")'\nviews:\n" +
        "  - type: list\n    name: S\n    sort:\n      - property: rank\n        direction: DESC\n" +
        "  - type: list\n    name: G\n    groupBy:\n      property: rank\n      direction: ASC\n",
    );
    expect(names(await section("/o.base", "S"))).toEqual(["note 1", "Note 2", "Note 10", "Apple", "Banana"]);
    expect(names(await section("/o.base", "G"))).toEqual(["Apple", "Banana", "note 1", "Note 2", "Note 10"]);
  });
});

describe("parseBase view options", () => {
  it("reads list and cards options and falls back to the defaults", () => {
    const views = parseBase(
      "views:\n  - type: list\n    markers: numbers\n    indentProperties: true\n    separator: ' · '\n" +
        "  - type: list\n    markers: stars\n    separator: 3\n" +
        "  - type: cards\n    image: cover\n    imageFit: contain\n    imageAspectRatio: 0.75\n    cardSize: 240\n" +
        "  - type: cards\n    imageFit: ''\n    cardSize: -1\n" +
        "  - type: map\n    image: cover\n",
    ).views;
    expect(views.map((v) => v.layout)).toEqual([
      { kind: "list", markers: "numbers", indentProperties: true, separator: " · " },
      { kind: "list", markers: "bullets", indentProperties: false, separator: ", " },
      { kind: "cards", image: "cover", imageFit: "contain", imageAspectRatio: 0.75, cardSize: 240 },
      { kind: "cards", image: undefined, imageFit: "cover", imageAspectRatio: 1, cardSize: 200 },
      undefined,
    ]);
  });
});
