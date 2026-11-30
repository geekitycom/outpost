import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createApp } from "../src/app.js";
import type { Config } from "../src/config.js";

/** The Accept header BonBon sends. */
const BONBON = { Accept: "text/markdown, text/x-opml" };

let tmp: string;
let config: Config;

function put(rel: string, content: string | object): void {
  const file = join(config.domainsDir, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
}

function get(path: string, headers: Record<string, string> = {}): Promise<Response> {
  return createApp(config).fetch(
    new Request(`http://internal${path}`, { headers: { Host: "vault.test", ...headers } }),
  );
}

const text = async (path: string, headers: Record<string, string> = {}) =>
  (await get(path, headers)).text();

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "outpost-bonbon-"));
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
});
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("Content-Location", () => {
  it("names the index file that answered a folder URL, in HTML and raw", async () => {
    put("vault.test/my notes/index.md", "# Notes");
    for (const headers of [{}, BONBON]) {
      const res = await get("/my%20notes/", headers);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-location")).toBe("/my%20notes/index.md");
    }
  });

  it("names the root index, of any type", async () => {
    put("vault.test/index.html", "<p>home</p>");
    expect((await get("/")).headers.get("content-location")).toBe("/index.html");
  });

  it("is not sent for a file URL or a listing", async () => {
    put("vault.test/config.json", { directoryListing: true });
    put("vault.test/notes/index.md", "# Notes");
    put("vault.test/list/a.md", "# A");
    expect((await get("/notes/index.md")).headers.get("content-location")).toBeNull();
    expect((await get("/list/")).headers.get("content-location")).toBeNull();
    expect((await get("/list/", BONBON)).headers.get("content-location")).toBeNull();
  });
});

describe("Markdown directory listings", () => {
  beforeEach(() => {
    put("vault.test/config.json", { directoryListing: true });
    put("vault.test/notes/Titled.md", "---\ntitle: A *fine* title\n---\n# H1");
    put("vault.test/notes/Plain (1).md", "# Plain");
    put("vault.test/notes/Secret.md", "---\nprivate: true\ntitle: Secret\n---\n");
    put("vault.test/notes/pic.png", "png");
    put("vault.test/notes/sub/x.md", "x");
    put("vault.test/notes/.obsidian/y.md", "y");
    put("vault.test/notes/_drafts/z.md", "z");
  });

  it("lists folders, then notes by title, as absolute links", async () => {
    for (const ask of [() => get("/notes/", BONBON), () => get("/notes/?format=md")]) {
      const res = await ask();
      expect(res.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
      expect(await res.text()).toBe(
        [
          "# /notes/",
          "",
          "- [../](http://vault.test/)",
          "- [sub/](http://vault.test/notes/sub/)",
          "- [pic.png](http://vault.test/notes/pic.png)",
          "- [Plain (1)](http://vault.test/notes/Plain%20%281%29.md)",
          "- [A \\*fine\\* title](http://vault.test/notes/Titled.md)",
          "",
        ].join("\n"),
      );
    }
  });

  it("has no parent link at the root", async () => {
    const body = await text("/", BONBON);
    expect(body).toBe("# /\n\n- [notes/](http://vault.test/notes/)\n");
  });

  it("stays HTML for a browser", async () => {
    const res = await get("/notes/", { Accept: "text/html,application/xhtml+xml" });
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
  });
});

describe("front matter metadata on the HTML page", () => {
  const page = async (source: string, path = "/notes/a.md") => {
    put(`vault.test${path}`, source);
    return text(path);
  };

  it("takes <title> from front matter, then the H1, then siteTitle, then the file name", async () => {
    expect(await page("---\ntitle: FM\n---\n# H1")).toContain("<title>FM</title>");
    expect(await page("# H1")).toContain("<title>H1</title>");
    expect(await page("No heading")).toContain("<title>a</title>");
    put("vault.test/config.json", { siteTitle: "Site" });
    expect(await page("No heading")).toContain("<title>Site</title>");
  });

  it("sends description, Open Graph, and Twitter card tags, escaped", async () => {
    const html = await page(
      '---\ntitle: Q&A "now"\ndescription: <b>Bold</b> claims\nimage: ../img/cover.png\n---\nText',
    );
    expect(html).toContain('<meta name="description" content="&lt;b&gt;Bold&lt;/b&gt; claims">');
    expect(html).toContain('<meta property="og:title" content="Q&amp;A &quot;now&quot;">');
    expect(html).toContain('<meta property="og:description" content="&lt;b&gt;Bold&lt;/b&gt; claims">');
    expect(html).toContain('<meta property="og:url" content="http://vault.test/notes/a.md">');
    expect(html).toContain('<meta property="og:image" content="http://vault.test/img/cover.png">');
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image">');
  });

  it("accepts cover when image is absent, an absolute URL, or a wikilink", async () => {
    expect(await page("---\ncover: https://cdn.example/c.jpg\n---\n")).toContain(
      '<meta property="og:image" content="https://cdn.example/c.jpg">',
    );
    put("vault.test/files/My Cover.png", "png");
    expect(await page('---\nimage: "[[My Cover.png]]"\n---\n')).toContain(
      '<meta property="og:image" content="http://vault.test/files/My%20Cover.png">',
    );
  });

  it("drops an image that is not http(s), and uses a summary card", async () => {
    const html = await page("---\nimage: javascript:alert(1)\n---\n");
    expect(html).not.toContain("og:image");
    expect(html).toContain('<meta name="twitter:card" content="summary">');
  });

  it("uses the folder URL for an index", async () => {
    put("vault.test/notes/index.md", "# Home");
    expect(await text("/notes/")).toContain(
      '<meta property="og:url" content="http://vault.test/notes/">',
    );
  });
});

describe("aliases", () => {
  it("resolves [[Alias]] to the note that claims it, in HTML and raw", async () => {
    put("vault.test/config.json", { convertObsidianMarkdown: true });
    put("vault.test/people/Ada Lovelace.md", "---\naliases:\n  - Ada\n  - The Countess\n---\n");
    put("vault.test/a.md", "See [[ada]] and [[The Countess|her]].");
    const html = await text("/a.md");
    expect(html).toContain('<a class="wikilink" href="/people/Ada%20Lovelace.md">ada</a>');
    expect(html).toContain('<a class="wikilink" href="/people/Ada%20Lovelace.md">her</a>');
    expect(await text("/a.md", BONBON)).toBe(
      "See [ada](http://vault.test/people/Ada%20Lovelace.md) and " +
        "[her](http://vault.test/people/Ada%20Lovelace.md).",
    );
  });

  it("reads alias and a single string", async () => {
    put("vault.test/One.md", "---\nalias: Uno\n---\n");
    put("vault.test/Two.md", "---\naliases: Dos\n---\n");
    put("vault.test/a.md", "[[Uno]] [[Dos]]");
    const html = await text("/a.md");
    expect(html).toContain('href="/One.md">Uno</a>');
    expect(html).toContain('href="/Two.md">Dos</a>');
  });

  it("lets a file name win over an alias", async () => {
    put("vault.test/Target.md", "# Real");
    put("vault.test/Other.md", "---\naliases: [Target]\n---\n");
    put("vault.test/a.md", "[[Target]]");
    expect(await text("/a.md")).toContain('href="/Target.md">Target</a>');
  });

  it("picks the nearest note when several claim an alias", async () => {
    put("vault.test/x/Far.md", "---\naliases: [Shared]\n---\n");
    put("vault.test/y/z/Near.md", "---\naliases: [Shared]\n---\n");
    put("vault.test/y/Source.md", "[[Shared]]");
    expect(await text("/y/Source.md")).toContain('href="/y/z/Near.md">Shared</a>');
  });

  it("ignores a private note's aliases", async () => {
    put("vault.test/Hidden.md", "---\nprivate: true\naliases: [Ghost]\n---\n");
    put("vault.test/a.md", "[[Ghost]]");
    expect(await text("/a.md")).toContain('<span class="wikilink unresolved">Ghost</span>');
  });
});
