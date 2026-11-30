import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createApp } from "../src/app.js";
import type { Config } from "../src/config.js";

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

/** The HTML page for `source` served as `/note.md`. */
async function html(source: string): Promise<string> {
  put("vault.test/note.md", source);
  return (await get("/note.md")).text();
}

/** The raw Markdown for `source` served as `/note.md`, as BonBon asks for it. */
async function raw(source: string): Promise<string> {
  put("vault.test/note.md", source);
  const res = await get("/note.md", { Accept: "text/markdown, text/x-opml" });
  expect(res.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
  return Buffer.from(await res.arrayBuffer()).toString("utf8");
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "outpost-obsidian-"));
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
  put("vault.test/Other.md", "# Other");
});
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("%%comments%%", () => {
  it.each([
    ["an inline comment", "Visible %%secret plan%% text.\n", "Visible  text.\n"],
    [
      "a block comment over several paragraphs",
      "Before.\n\n%%\nsecret one\n\nsecret two\n%%\n\nAfter.\n",
      "Before.\n\n\n\nAfter.\n",
    ],
    ["two comments on a line", "a %%x%% b %%y%% c\n", "a  b  c\n"],
    ["an unclosed comment, to the end of the note", "Shown.\n\n%%\nsecret\n\nmore secret\n", "Shown.\n\n"],
    ["a comment closed inside code", "a %%secret `x%%` b\n", "a ` b\n"],
  ])("removes %s from HTML and raw Markdown", async (_, source, expected) => {
    for (const config of [{}, { convertWikilinks: true }]) {
      put("vault.test/config.json", config);
      expect(await raw(source)).toBe(expected);
      expect(await html(source)).not.toMatch(/secret|%%/);
    }
  });

  it("keeps %% in code spans, fenced code, and indented code", async () => {
    const source = [
      "Use `%%x%%` here.",
      "",
      "```",
      "%% fenced %%",
      "```",
      "",
      "    %% indented %%",
      "",
      "> ```",
      "> %% quoted fence %%",
      "> ```",
      "",
    ].join("\n");
    expect(await raw(source)).toBe(source);
    const page = await html(source);
    expect(page).toContain("<code>%%x%%</code>");
    expect(page).toContain("%% fenced %%");
    expect(page).toContain("%% indented %%");
    expect(page).toContain("%% quoted fence %%");
  });

  it("leaves front matter alone and strips only the body", async () => {
    const source = '---\ntitle: "50%% off %%"\n---\nBody %%hidden%% end.\n';
    expect(await raw(source)).toBe('---\ntitle: "50%% off %%"\n---\nBody  end.\n');
  });

  it("does not take the page title from a commented heading", async () => {
    expect(await html("%%\n# Draft title\n%%\n# Real\n")).toContain("<title>Real</title>");
  });

  it("keeps CRLF line endings around a comment", async () => {
    expect(await raw("One %%x%%\r\n\r\nTwo\r\n")).toBe("One \r\n\r\nTwo\r\n");
  });
});
