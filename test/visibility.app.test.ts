import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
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

/** Status, headers, and body: everything that could tell two 404s apart. */
async function snapshot(res: Response): Promise<[number, string[][], string]> {
  return [res.status, [...res.headers], await res.text()];
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "outpost-visibility-"));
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
});
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("front matter in a served note", () => {
  it("renders only the body, and raw Markdown keeps the file's bytes", async () => {
    const source = "---\ntitle: Secret title\ntags: [x]\n---\n# Heading\n\nText.\n";
    put("vault.test/a.md", source);

    const html = await (await get("/a.md")).text();
    expect(html).toContain("<h1");
    expect(html).not.toContain("Secret title");
    expect(html).not.toContain("tags:");

    expect(await (await get("/a.md?format=md")).text()).toBe(source);
  });

  it("renders a note whose --- never closes as plain Markdown", async () => {
    put("vault.test/a.md", "---\nNot front matter\n");
    const res = await get("/a.md");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Not front matter");
  });

  it("strips front matter after a BOM with CRLF line endings", async () => {
    put("vault.test/a.md", "﻿---\r\nprivate: false\r\nkey: hidden\r\n---\r\n# Shown\r\n");
    const html = await (await get("/a.md")).text();
    expect(html).toContain("Shown");
    expect(html).not.toContain("hidden");
  });
});

describe("private notes", () => {
  const raw = [
    ["HTML", "/x.md", {}],
    ["?format=md", "/x.md?format=md", {}],
    ["Accept: text/markdown", "/x.md", { Accept: "text/markdown" }],
  ] as const;

  it.each(raw)("answer exactly like a missing file (%s)", async (_label, path, headers) => {
    put("vault.test/x.md", "---\nprivate: true\n---\nSecret");
    const hidden = await snapshot(await get(path, headers));
    rmSync(join(domainsDir, "vault.test", "x.md"));
    const missing = await snapshot(await get(path, headers));
    expect(hidden[0]).toBe(404);
    expect(hidden).toEqual(missing);
  });

  it("hides malformed front matter and logs the file", async () => {
    put("vault.test/x.md", "---\na: [1\n---\nSecret");
    expect((await get("/x.md")).status).toBe(404);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("x.md"));
  });

  it("hides every note under defaultVisibility private unless it says public", async () => {
    put("vault.test/config.json", { defaultVisibility: "private" });
    put("vault.test/plain.md", "No front matter");
    put("vault.test/shown.md", "---\npublic: true\n---\nShown");
    put("vault.test/pic.png", "png");
    expect((await get("/plain.md")).status).toBe(404);
    expect((await get("/shown.md")).status).toBe(200);
    expect((await get("/pic.png")).status).toBe(200);
  });

  it("ignores an invalid defaultVisibility", async () => {
    put("vault.test/config.json", { defaultVisibility: "hidden" });
    put("vault.test/plain.md", "No front matter");
    expect((await get("/plain.md")).status).toBe(200);
  });

  it("applies to extension-less files served as Markdown", async () => {
    put("vault.test/config.json", { defaultExtension: "md" });
    put("vault.test/note", "---\nprivate: true\n---\nSecret");
    expect((await get("/note")).status).toBe(404);
  });

  it("leaves other file types alone", async () => {
    put("vault.test/page.html", "---\nprivate: true\n---\n<p>hi</p>");
    expect((await get("/page.html")).status).toBe(200);
  });

  it("are left out of directory listings", async () => {
    put("vault.test/config.json", { directoryListing: true });
    put("vault.test/notes/open.md", "Open");
    put("vault.test/notes/secret.md", "---\nprivate: true\n---\nSecret");
    const html = await (await get("/notes/")).text();
    expect(html).toContain("open.md");
    expect(html).not.toContain("secret.md");
  });

  it("count as absent for a directory's index", async () => {
    put("vault.test/config.json", { directoryListing: true });
    put("vault.test/notes/index.md", "---\nprivate: true\n---\n# Secret index");
    put("vault.test/notes/open.md", "Open");
    const res = await get("/notes/");
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).not.toContain("Secret index");
    expect(html).toContain("open.md");

    put("vault.test/config.json", {});
    expect((await get("/notes/")).status).toBe(404);
  });

  it("are not wikilink targets", async () => {
    put("vault.test/a.md", "See [[secret]] and [[open]].");
    put("vault.test/sub/secret.md", "---\nprivate: true\n---\nSecret");
    put("vault.test/open.md", "Open");
    const html = await (await get("/a.md")).text();
    expect(html).toContain('<span class="wikilink unresolved">secret</span>');
    expect(html).not.toContain("sub/secret");
    expect(html).toContain('href="/open.md"');
  });

  it("change visibility as soon as the file changes", async () => {
    const file = join(domainsDir, "vault.test", "x.md");
    put("vault.test/x.md", "---\npublic: true\n---\nHi");
    expect((await get("/x.md")).status).toBe(200);

    // Same size (YAML reads 0000 as 0), so only the mtime marks the change.
    writeFileSync(file, "---\npublic: 0000\n---\nHi");
    utimesSync(file, new Date(), new Date(Date.now() + 5000));
    expect((await get("/x.md")).status).toBe(404);
  });
});

describe("admin select", () => {
  const auth = `Basic ${Buffer.from("andrew:plainpass").toString("base64")}`;
  const blank = { indexFilename: "", defaultType: "", defaultExtension: "", siteTitle: "" };

  function post(fields: Record<string, string>): Promise<Response> {
    return createApp(config).fetch(
      new Request("http://internal/admin", {
        method: "POST",
        headers: {
          Host: "vault.test",
          Authorization: auth,
          Origin: "https://vault.test",
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ ...blank, ...fields }).toString(),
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

  beforeEach(() => {
    put("default/config.json", { admin: { enabled: true, username: "andrew", password: "plainpass" } });
  });

  it("round-trips the setting through the host's config.json", async () => {
    expect(await page()).toContain('<option value="public" selected>');

    expect((await post({ defaultVisibility: "public" })).status).toBe(303);
    expect(own()).not.toHaveProperty("defaultVisibility");

    await post({ defaultVisibility: "private" });
    expect(own()).toMatchObject({ defaultVisibility: "private" });
    expect(await page()).toContain('<option value="private" selected>');

    // The host already sets it, so choosing the inherited value still writes it.
    await post({ defaultVisibility: "public" });
    expect(own()).toMatchObject({ defaultVisibility: "public" });
  });

  it("rejects an unknown value", async () => {
    const res = await post({ defaultVisibility: "secret" });
    expect(res.status).toBe(400);
  });

  it("leaves the key alone when the form has no select", async () => {
    put("vault.test/config.json", { defaultVisibility: "private" });
    await post({});
    expect(own()).toMatchObject({ defaultVisibility: "private" });
  });
});
