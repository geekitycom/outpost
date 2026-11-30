import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createApp } from "../src/app.js";
import type { Config } from "../src/config.js";

let tmp: string;
let domainsDir: string;
let config: Config;

function put(rel: string, content: string | object): void {
  const file = join(domainsDir, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
}

function get(path: string, headers: Record<string, string> = {}): Promise<Response> {
  return createApp(config).fetch(
    new Request(`http://internal${path}`, { headers: { Host: "vault.test", ...headers } }),
  );
}

/**
 * The raw Markdown of `/note.md` after writing `source` there, decoded without
 * dropping a BOM as `Response.text()` would.
 */
async function raw(source: string, headers: Record<string, string> = {}): Promise<string> {
  put("vault.test/note.md", source);
  const res = await get("/note.md?format=md", headers);
  return Buffer.from(await res.arrayBuffer()).toString("utf8");
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "outpost-rawmd-"));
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
  put("vault.test/config.json", { convertObsidianMarkdown: true });
  put("vault.test/Other.md", "# Other");
  put("vault.test/dir/Paren (1).md", "# Paren");
  put("vault.test/pics/cat.png", "png");
});
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const sample = "---\nup: \"[[Other]]\"\n---\n# Title\n\nSee [[Other]] and `[[Other]]`.\n";

describe("raw Markdown with convertObsidianMarkdown off", () => {
  it("returns the file's bytes", async () => {
    put("vault.test/config.json", {});
    expect(await raw(sample)).toBe(sample);
  });
});

describe("raw Markdown with convertObsidianMarkdown on", () => {
  it.each([
    ["[[Other]]", "[Other](http://vault.test/Other.md)"],
    ["[[Other|the other]]", "[the other](http://vault.test/Other.md)"],
    ["[[Other#Big Heading]]", "[Other \\> Big Heading](http://vault.test/Other.md#big-heading)"],
    ["[[Other#Big Heading|go]]", "[go](http://vault.test/Other.md#big-heading)"],
    ["[[#Local Part]]", "[Local Part](#local-part)"],
    ["[[Other.md]]", "[Other](http://vault.test/Other.md)"],
    ["[[/Other]]", "[/Other](http://vault.test/Other.md)"],
    ["![[Other]]", "[Other](http://vault.test/Other.md)"],
    ["![[cat.png]]", "![cat.png](http://vault.test/pics/cat.png)"],
    ["![[cat.png|A cat|300]]", "![A cat](http://vault.test/pics/cat.png)"],
    ["![[cat.png|300x200]]", "![cat.png](http://vault.test/pics/cat.png)"],
    ["[[Paren (1)]]", "[Paren (1)](http://vault.test/dir/Paren%20%281%29.md)"],
    ["[[Other|a *b* <c> d\\_e]]", "[a \\*b\\* \\<c\\> d\\\\\\_e](http://vault.test/Other.md)"],
    ["[[Missing]]", "Missing"],
    ["[[Missing|has *stars*]]", "has \\*stars\\*"],
    ["![[gone.png|Gone]]", "Gone"],
  ])("converts %s", async (link, expected) => {
    expect(await raw(`Before ${link} after.\n`)).toBe(`Before ${expected} after.\n`);
  });

  it("leaves front matter, code spans, and code blocks untouched", async () => {
    const source = [
      "---",
      'related: "[[Other]]"',
      "---",
      "Inline `[[Other]]` and [[Other]].",
      "",
      "```",
      "[[Other]]",
      "```",
      "",
      "    [[Other]] indented",
      "",
    ].join("\n");
    expect(await raw(source)).toBe(
      source.replace("and [[Other]].", "and [Other](http://vault.test/Other.md)."),
    );
  });

  it("converts links in headings, quotes, lists, tables, and emphasis", async () => {
    const source = [
      "# About [[Other]]",
      "> quoted [[Other]]",
      "> second [[Missing]]",
      "",
      "- item [[Other]]",
      "  - nested *[[Other|x]]*",
      "",
      "| a | b |",
      "|---|---|",
      "| [[Other\\|y]] | ![[cat.png]] |",
      "",
    ].join("\n");
    const url = "http://vault.test/Other.md";
    expect(await raw(source)).toBe(
      [
        `# About [Other](${url})`,
        `> quoted [Other](${url})`,
        "> second Missing",
        "",
        `- item [Other](${url})`,
        `  - nested *[x](${url})*`,
        "",
        "| a | b |",
        "|---|---|",
        `| [y](${url}) | ![cat.png](http://vault.test/pics/cat.png) |`,
        "",
      ].join("\n"),
    );
  });

  it("keeps CRLF line endings and a BOM", async () => {
    const source = "﻿---\r\na: 1\r\n---\r\nOne [[Other]]\r\n\r\nTwo [[Other]]\r\n";
    expect(await raw(source)).toBe(
      "﻿---\r\na: 1\r\n---\r\nOne [Other](http://vault.test/Other.md)\r\n\r\n" +
        "Two [Other](http://vault.test/Other.md)\r\n",
    );
  });

  it("does not link to a private note", async () => {
    put("vault.test/Secret.md", "---\nprivate: true\n---\nSecret");
    expect(await raw("[[Secret]]")).toBe("Secret");
  });

  it("converts for Accept: text/markdown with the same content type", async () => {
    put("vault.test/note.md", "[[Other]]");
    const res = await get("/note.md", { Accept: "text/markdown" });
    expect(res.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(await res.text()).toBe("[Other](http://vault.test/Other.md)");
  });

  it("uses forwarded headers only when they are trusted", async () => {
    const headers = { "X-Forwarded-Proto": "https" };
    expect(await raw("[[Other]]", headers)).toBe("[Other](https://vault.test/Other.md)");
    config.trustForwardedHeaders = false;
    expect(await raw("[[Other]]", headers)).toBe("[Other](http://vault.test/Other.md)");
  });

  it("keeps the port from the Host header", async () => {
    expect(await raw("[[Other]]", { Host: "vault.test:8080" })).toBe(
      "[Other](http://vault.test:8080/Other.md)",
    );
  });

  it("leaves the HTML page alone", async () => {
    put("vault.test/note.md", "[[Other]]");
    expect(await (await get("/note.md")).text()).toContain(
      '<a class="wikilink" href="/Other.md">Other</a>',
    );
  });
});

describe("admin checkbox", () => {
  const auth = `Basic ${Buffer.from("andrew:plainpass").toString("base64")}`;
  const blank = { indexFilename: "", defaultType: "", defaultExtension: "", siteTitle: "" };

  function post(checked: boolean): Promise<Response> {
    const pairs = [...Object.entries(blank), ["convertObsidianMarkdown", "off"]];
    if (checked) pairs.push(["convertObsidianMarkdown", "on"]);
    return createApp(config).fetch(
      new Request("http://internal/admin", {
        method: "POST",
        headers: {
          Host: "vault.test",
          Authorization: auth,
          Origin: "https://vault.test",
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams(pairs).toString(),
      }),
    );
  }
  const own = (): Record<string, unknown> =>
    JSON.parse(readFileSync(join(domainsDir, "vault.test", "config.json"), "utf8")) as Record<string, unknown>;
  const page = async (): Promise<string> =>
    (
      await createApp(config).fetch(
        new Request("http://internal/admin", { headers: { Host: "vault.test", Authorization: auth } }),
      )
    ).text();

  it("round-trips the setting through the host's config.json", async () => {
    put("vault.test/config.json", {});
    put("default/config.json", { admin: { enabled: true, username: "andrew", password: "plainpass" } });
    expect(await page()).toContain('<input name="convertObsidianMarkdown" type="checkbox">');

    expect((await post(false)).status).toBe(303);
    expect(own()).not.toHaveProperty("convertObsidianMarkdown");

    await post(true);
    expect(own()).toMatchObject({ convertObsidianMarkdown: true });
    expect(await page()).toContain('<input name="convertObsidianMarkdown" type="checkbox" checked>');
  });
});
