import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createApp } from "../src/app.js";
import type { Config } from "../src/config.js";

let tmp: string;
let config: Config;

function put(rel: string, content: string): void {
  const file = join(config.domainsDir, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function get(path: string): Promise<Response> {
  return createApp(config).fetch(
    new Request(`http://internal${path}`, { headers: { Host: "vault.test" } }),
  );
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "outpost-wikilinks-"));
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
});
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("wikilinks in a served page", () => {
  it("links [[b]] from notes/a.md to a file that serves", async () => {
    put("vault.test/notes/a.md", "# A\n\nSee [[b]] and [[c d|C]].");
    put("vault.test/notes/b.md", "# B");
    put("vault.test/archive/c d.md", "# C");
    put("vault.test/.obsidian/b.md", "hidden");

    const body = await (await get("/notes/a.md")).text();
    expect(body).toContain('<a class="wikilink" href="/notes/b.md">b</a>');
    expect(body).toContain('<a class="wikilink" href="/archive/c%20d.md">C</a>');

    expect((await get("/notes/b.md")).status).toBe(200);
    expect((await get("/archive/c%20d.md")).status).toBe(200);
  });

  it("does not resolve into another root of the cascade", async () => {
    put("vault.test/a.md", "[[shared]]");
    put("default/shared.md", "# Shared");
    const body = await (await get("/a.md")).text();
    expect(body).toContain('<span class="wikilink unresolved">shared</span>');
  });

  it("serves the raw source untouched", async () => {
    put("vault.test/a.md", "[[b]]");
    expect(await (await get("/a.md?format=md")).text()).toBe("[[b]]");
  });
});
