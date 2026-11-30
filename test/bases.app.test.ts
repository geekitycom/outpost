import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createApp } from "../src/app.js";
import type { Config } from "../src/config.js";

let tmp: string;
let domainsDir: string;
let config: Config;

function put(rel: string, content: string | object): void {
  const file = join(domainsDir, "vault.test", rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
}

function get(path: string, headers: Record<string, string> = {}): Promise<Response> {
  return createApp(config).fetch(
    new Request(`http://internal${path}`, { headers: { Host: "vault.test", ...headers } }),
  );
}

async function html(path: string): Promise<string> {
  const res = await get(path);
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toContain("text/html");
  return res.text();
}

/** The link text in each table row's first cell, in order: the rows' notes. */
function linkTexts(page: string): string[] {
  return [...page.matchAll(/<tr><td><a href="[^"]*">([^<]*)<\/a>/g)].map((m) => m[1]!);
}

const FOLDER_BASE = `
filters:
  and:
    - file.inFolder(this.file.folder)
views:
  - type: table
    name: Notes
    order: [file.name]
    sort:
      - property: file.name
        direction: ASC
`;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "outpost-bases-"));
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
  put("Alpha.md", "# Alpha\n");
  put("Beta.md", "---\nstatus: done\n---\n# Beta\n");
  put("Secret.md", "---\nprivate: true\n---\n# Secret\n");
  put("notes/Gamma.md", "# Gamma\n");
  put("notes/Delta Note.md", "---\npublic: false\n---\n# Delta\n");
});
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("index.base as a homepage or folder index", () => {
  it("serves the root index.base at / with file.inFolder(this.file.folder)", async () => {
    put("index.base", FOLDER_BASE);
    const page = await html("/");
    expect(page).toContain("<h2>Notes</h2>");
    // inFolder includes subfolders, as the Bases docs say; the vault root holds every note.
    expect(linkTexts(page)).toEqual(["Alpha", "Beta", "Gamma"]);
    expect(page).toContain('<a href="/Alpha.md">Alpha</a>');
    expect(page).toContain('<a href="/notes/Gamma.md">Gamma</a>');
    expect(page).toContain('<title>index</title>');
    expect(page).toContain('href="index.base?format=md"');
  });

  it("lists only the base's own folder with file.folder == this.file.folder", async () => {
    put("index.base", "filters: 'file.folder == this.file.folder'\n");
    expect(linkTexts(await html("/"))).toEqual(["Alpha", "Beta"]);
  });

  it("serves notes/index.base at /notes/ listing that folder", async () => {
    put("notes/index.base", FOLDER_BASE);
    put("notes/deeper/Epsilon.md", "# Epsilon\n");
    const page = await html("/notes/");
    expect(linkTexts(page)).toEqual(["Epsilon", "Gamma"]);
    expect(page).toContain('<a href="/notes/deeper/Epsilon.md">Epsilon</a>');
  });

  it("lets index.md win over index.base", async () => {
    put("index.base", FOLDER_BASE);
    put("index.md", "# Home page\n");
    const page = await html("/");
    expect(page).toContain("Home page");
    expect(page).not.toContain("<h2>Notes</h2>");
  });

  it("serves a base by its own name too, titled by its file name", async () => {
    put("notes/Reading list.base", FOLDER_BASE);
    const page = await html("/notes/Reading%20list.base");
    expect(page).toContain("<title>Reading list</title>");
    expect(linkTexts(page)).toEqual(["Gamma"]);
  });

  it("shows .base files in a directory listing", async () => {
    put("config.json", { directoryListing: true });
    put("lists/Books.base", FOLDER_BASE);
    const page = await html("/lists/");
    expect(page).toContain('href="/lists/Books.base"');
  });
});

describe("visibility", () => {
  it("never shows a private note, even when a filter names it", async () => {
    put("index.base", "filters:\n  or:\n    - 'file.name == \"Secret.md\"'\n    - 'file.basename == \"Delta Note\"'\n    - 'true'\n");
    const page = await html("/");
    expect(page).not.toContain("Secret");
    expect(page).not.toContain("Delta");
  });

  it("follows defaultVisibility for notes that do not say", async () => {
    put("config.json", { defaultVisibility: "private" });
    put("Open.md", "---\npublic: true\n---\n# Open\n");
    put("index.base", "views:\n  - type: table\n    name: All\n");
    expect(linkTexts(await html("/"))).toEqual(["Open"]);
  });
});

describe("views", () => {
  beforeEach(() => {
    put("books/Dune.md", "---\nrating: 9\ngenre: scifi\nauthor: \"[[Frank Herbert]]\"\nread: 2023-05-01\nfinished: true\n---\n");
    put("books/Emma.md", "---\nrating: 7\ngenre: classic\nfinished: false\n---\n");
    put("books/Neuromancer.md", "---\nrating: 8\ngenre: scifi\ntopics: [cyber, noir]\n---\n");
    put("books/Ulysses.md", "---\nrating: 5\ngenre: classic\n---\n");
    put("books/Untitled.md", "---\ngenre: scifi\n---\n");
    put("people/Frank Herbert.md", "# Frank Herbert\n");
  });

  const BOOKS = `
filters: file.inFolder("books")
formulas:
  stars: 'if(rating, "*".repeat((rating / 2).floor()), "")'
properties:
  note.rating:
    displayName: Score
  formula.stars:
    displayName: Stars
views:
  - type: table
    name: Top rated
    order: [file.name, rating, formula.stars, author, read, finished, topics]
    sort:
      - property: rating
        direction: DESC
    limit: 3
  - type: table
    name: By genre
    groupBy:
      property: genre
      direction: ASC
    sort:
      - property: file.name
        direction: DESC
    order: [file.name, genre]
  - type: cards
    name: Gallery
    filters: 'genre == "classic"'
`;

  it("sorts, limits, and fills cells", async () => {
    put("books/index.base", BOOKS);
    const page = await html("/books/");
    const top = page.slice(page.indexOf("Top rated"), page.indexOf("By genre"));
    expect(linkTexts(top)).toEqual(["Dune", "Neuromancer", "Emma"]);
    expect(top).toContain("<th>Name</th><th>Score</th><th>Stars</th><th>author</th>");
    expect(top).toContain(
      '<td><a href="/books/Dune.md">Dune</a></td><td>9</td><td>****</td><td><a href="/people/Frank%20Herbert.md">Frank Herbert</a></td><td>2023-05-01</td><td>✓</td><td></td>',
    );
    expect(top).toContain("<td>cyber, noir</td>");
  });

  it("groups rows into sections, with empty values last", async () => {
    put("books/index.base", BOOKS);
    const page = await html("/books/");
    const byGenre = page.slice(page.indexOf("By genre"), page.indexOf("Gallery"));
    expect([...byGenre.matchAll(/<h3>([^<]*)<\/h3>/g)].map((m) => m[1])).toEqual(["classic", "scifi"]);
    const scifi = byGenre.slice(byGenre.indexOf("<h3>scifi"));
    expect(linkTexts(scifi)).toEqual(["Untitled", "Neuromancer", "Dune"]);
  });

  it("draws other view types as tables and says so", async () => {
    put("books/index.base", BOOKS);
    const page = await html("/books/");
    const gallery = page.slice(page.indexOf("<h2>Gallery"));
    expect(gallery).toContain("in Obsidian this is a cards view");
    expect(linkTexts(gallery)).toEqual(["Emma", "Ulysses"]);
  });

  it("resolves link cells to the note a wikilink would open", async () => {
    put("y/Source.md", "---\nsee: \"[[Dup]]\"\nother: \"[[Unique Name]]\"\n---\n");
    put("x/Dup.md", "");
    put("y/z/Dup.md", "");
    put("w/unique name.md", "");
    put("y/index.base", "filters: 'file.name == \"Source.md\"'\nviews:\n  - name: L\n    order: [see, other]\n");
    const page = await html("/y/");
    expect(page).toContain('<td><a href="/y/z/Dup.md">Dup</a></td><td><a href="/w/unique%20name.md">Unique Name</a></td>');
  });

  it("escapes values and names", async () => {
    put("x/<b>.md", "---\nnote: \"<script>alert(1)</script>\"\n---\n");
    put("x/index.base", "properties:\n  note:\n    displayName: \"<i>Note</i>\"\nviews:\n  - name: \"<h1>\"\n    order: [file.name, note]\n");
    const page = await html("/x/");
    expect(page).not.toContain("<script>alert");
    expect(page).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(page).toContain("<th>&lt;i&gt;Note&lt;/i&gt;</th>");
    expect(page).toContain("<h2>&lt;h1&gt;</h2>");
    expect(page).toContain('<a href="/x/%3Cb%3E.md">&lt;b&gt;</a>');
  });

  it("drops rows and warns once for an unknown function", async () => {
    put("books/index.base", "filters:\n  or:\n    - 'file.inFolder(\"books\") && random() > 0'\n    - 'file.name == \"Alpha.md\"'\n");
    const page = await html("/books/");
    expect(linkTexts(page)).toEqual(["Alpha"]);
    expect(page.match(/class="base-warning"/g)).toHaveLength(1);
    expect(page).toContain("Unsupported: random()");
  });

  it("drops every row for a filter it cannot parse, inside not too", async () => {
    put("books/index.base", "filters:\n  not:\n    - 'rating >'\n");
    const page = await html("/books/");
    expect(linkTexts(page)).toEqual([]);
    expect(page).toContain("Could not read the expression");
  });
});

describe("tags and links from the note body", () => {
  it("reads inline #tags and body wikilinks, skipping code", async () => {
    put("t/One.md", "---\ntags: [project]\n---\nWorking on #idea/small with [[Hub]].\n");
    put("t/Two.md", "Code: `#idea` and\n```\n[[Hub]] #idea\n```\n#123 is not a tag\n");
    put("t/Hub.md", "# Hub\n");
    put("t/Three.md", "---\nup: \"[[Hub]]\"\n---\n");
    put("t/tags.base", "filters: 'file.hasTag(\"idea\")'\nviews:\n  - name: T\n    order: [file.name, file.tags]\n");
    put("t/Hub-links.base", "filters: 'file.hasLink(\"Hub\")'\n");
    const tags = await html("/t/tags.base");
    expect(linkTexts(tags)).toEqual(["One"]);
    expect(tags).toContain("<td>project, idea/small</td>");
    expect(linkTexts(await html("/t/Hub-links.base"))).toEqual(["One", "Three"]);
  });
});

describe("raw Markdown", () => {
  beforeEach(() => {
    put("index.base", `${FOLDER_BASE}  - type: table\n    name: Done\n    filters: 'status == "done"'\n    order: [file.name, status]\n`);
  });

  const expected = [
    "# index",
    "",
    "## Notes",
    "",
    "| Name |",
    "| --- |",
    "| [Alpha](http://vault.test/Alpha.md) |",
    "| [Beta](http://vault.test/Beta.md) |",
    "| [Gamma](http://vault.test/notes/Gamma.md) |",
    "",
    "## Done",
    "",
    "| Name | status |",
    "| --- | --- |",
    "| [Beta](http://vault.test/Beta.md) | done |",
    "",
  ].join("\n");

  it("answers Accept: text/markdown, text/x-opml with Markdown tables", async () => {
    const res = await get("/", { Accept: "text/markdown, text/x-opml" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(await res.text()).toBe(expected);
  });

  it("answers ?format=md the same, with the forwarded origin", async () => {
    const res = await get("/index.base?format=md", { "X-Forwarded-Proto": "https" });
    expect(await res.text()).toBe(expected.replaceAll("http://", "https://"));
  });

  it("escapes Markdown syntax in cells", async () => {
    put("A|B.md", "---\nstatus: \"*x* | [y]\"\n---\n");
    put("pipes.base", "filters: 'file.name.startsWith(\"A|\")'\nviews:\n  - name: P\n    order: [file.name, status]\n");
    const text = await (await get("/pipes.base?format=md")).text();
    expect(text).toContain("| [A\\|B](http://vault.test/A%7CB.md) | \\*x\\* \\| \\[y\\] |");
  });
});

describe("malformed base", () => {
  beforeEach(() => {
    put("bad.base", "views: [\n  - oops\n");
  });

  it("renders an error page with status 500", async () => {
    const res = await get("/bad.base");
    expect(res.status).toBe(500);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(await res.text()).toContain("Could not read bad.base");
  });

  it("answers raw requests with plain text", async () => {
    const res = await get("/bad.base?format=md");
    expect(res.status).toBe(500);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await res.text()).toMatch(/^500 Internal Server Error: Could not read bad\.base/);
  });

  it("keeps serving other pages", async () => {
    await get("/bad.base");
    expect((await get("/Alpha.md")).status).toBe(200);
  });
});
