import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createApp } from "../src/app.js";
import type { Config } from "../src/config.js";
import { resolveInRoots } from "../src/resolve.js";

const exampleDir = resolve(__dirname, "..", "domains.example");

let tmp: string;
let domainsDir: string;
let config: Config;

/** Write `<domainsDir>/<rel>`, creating parent folders. */
function put(rel: string, content: string | object = "x"): void {
  const file = join(domainsDir, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
}

function get(path: string, host = "vault.test", cfg: Config = config): Promise<Response> {
  return createApp(cfg).fetch(
    new Request(`http://internal${path}`, { headers: { Host: host } }),
  );
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "outpost-dirlist-"));
  domainsDir = join(tmp, "domains");
  mkdirSync(domainsDir);
  config = {
    port: 3000,
    host: "127.0.0.1",
    domainsDir,
    defaultDomain: "default",
    exampleDir,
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

describe("directory listing off (default)", () => {
  it("falls through to the example welcome page at / when the host has no index", async () => {
    put("vault.test/Notes/a.md", "# A");
    const res = await get("/");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Welcome to Outpost");
  });

  it("404s a subdirectory without an index", async () => {
    put("vault.test/Notes/a.md", "# A");
    expect((await get("/Notes/")).status).toBe(404);
  });

  it("ignores a non-boolean value", async () => {
    put("vault.test/config.json", { directoryListing: "true" });
    put("vault.test/Notes/a.md");
    expect((await get("/Notes/")).status).toBe(404);
  });
});

describe("directory listing on", () => {
  beforeEach(() => {
    put("vault.test/config.json", { directoryListing: true });
  });

  it("lists the host folder at / instead of falling through to the welcome page", async () => {
    put("vault.test/Notes/a.md", "# A");
    put("vault.test/readme.md", "hello");
    const res = await get("/");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("cache-control")).toBeNull();
    const body = await res.text();
    expect(body).not.toContain("Welcome to Outpost");
    expect(body).toContain("<title>/</title>");
    expect(body).toContain('href="/Notes/"');
    expect(body).toContain('href="/readme.md"');
    expect(body).not.toContain("../");
    // Directories sort before files.
    expect(body.indexOf('href="/Notes/"')).toBeLessThan(body.indexOf('href="/readme.md"'));
    // The styled template from domains.example won the cascade.
    expect(body).toContain('href="/css/directory.css"');
  });

  it("lists a subdirectory with a parent link", async () => {
    put("vault.test/Notes/Daily/2026-11-30.md");
    put("vault.test/Notes/b.md");
    put("vault.test/Notes/A.md");
    const body = await (await get("/Notes/Daily/")).text();
    expect(body).toContain("<title>/Notes/Daily/</title>");
    expect(body).toContain('<a href="/Notes/">../</a>');
    expect(body).toContain('href="/Notes/Daily/2026-11-30.md"');
    const notes = await (await get("/Notes/")).text();
    expect(notes).toContain('<a href="/">../</a>');
    // Case-insensitive name order: A.md before b.md.
    expect(notes.indexOf("/Notes/A.md")).toBeLessThan(notes.indexOf("/Notes/b.md"));
  });

  it("still redirects a directory URL without its trailing slash", async () => {
    put("vault.test/Notes/a.md");
    const res = await get("/Notes?x=1");
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe("/Notes/?x=1");
  });

  it("serves the index file when the directory has one", async () => {
    put("vault.test/Notes/index.md", "# The index");
    put("vault.test/Notes/a.md");
    const body = await (await get("/Notes/")).text();
    expect(body).toContain('<h1 id="the-index">The index</h1>');
    expect(body).not.toContain('href="/Notes/a.md"');
  });

  it("lists the root that owns the directory instead of a later root's index", async () => {
    put("default/Notes/index.html", "<p>default index</p>");
    put("vault.test/Notes/a.md");
    const body = await (await get("/Notes/")).text();
    expect(body).not.toContain("default index");
    expect(body).toContain('href="/Notes/a.md"');
  });

  it("still 404s hidden and underscore directories", async () => {
    put("vault.test/_private/a.md");
    put("vault.test/.obsidian/app.json");
    expect((await get("/_private/")).status).toBe(404);
    expect((await get("/.obsidian/")).status).toBe(404);
  });

  it("omits hidden, underscore, config.json, and escaping-symlink entries", async () => {
    put("vault.test/visible.md");
    put("vault.test/.obsidian/app.json");
    put("vault.test/.hidden.md");
    put("vault.test/_templates/x.eta");
    put("vault.test/Sub/Config.JSON", "{}");
    put("vault.test/Sub/kept.md");
    mkdirSync(join(tmp, "outside"));
    writeFileSync(join(tmp, "outside", "secret.txt"), "s");
    symlinkSync(join(tmp, "outside"), join(domainsDir, "vault.test", "escape-dir"));
    symlinkSync(join(tmp, "outside", "secret.txt"), join(domainsDir, "vault.test", "escape.txt"));
    symlinkSync(join(domainsDir, "vault.test", "visible.md"), join(domainsDir, "vault.test", "alias.md"));
    symlinkSync(join(tmp, "nowhere"), join(domainsDir, "vault.test", "dangling.md"));

    const body = await (await get("/")).text();
    expect(body).toContain('href="/visible.md"');
    expect(body).toContain('href="/alias.md"');
    for (const name of [".obsidian", ".hidden.md", "_templates", "config.json", "escape-dir", "escape.txt", "dangling.md"]) {
      expect(body).not.toContain(name);
    }
    const sub = await (await get("/Sub/")).text();
    expect(sub).toContain('href="/Sub/kept.md"');
    expect(sub.toLowerCase()).not.toContain("config.json");
  });

  it("does not list a symlinked directory that leaves the domain folder", async () => {
    mkdirSync(join(tmp, "outside"));
    writeFileSync(join(tmp, "outside", "secret.txt"), "s");
    mkdirSync(join(domainsDir, "vault.test"), { recursive: true });
    symlinkSync(join(tmp, "outside"), join(domainsDir, "vault.test", "escape"));
    expect((await get("/escape/")).status).toBe(404);
  });

  it("encodes names in hrefs and escapes them in text", async () => {
    put("vault.test/My Notes & <Stuff>/a b.md");
    put("vault.test/x&y<z>.md");
    const body = await (await get("/")).text();
    expect(body).toContain('href="/My%20Notes%20%26%20%3CStuff%3E/"');
    expect(body).toContain("My Notes &amp; &lt;Stuff&gt;/");
    expect(body).toContain('href="/x%26y%3Cz%3E.md"');
    expect(body).toContain("x&amp;y&lt;z&gt;.md");
    expect(body).not.toContain("<Stuff>");

    const sub = await get("/My%20Notes%20%26%20%3CStuff%3E/");
    expect(sub.status).toBe(200);
    const subBody = await sub.text();
    expect(subBody).toContain("<title>/My Notes &amp; &lt;Stuff&gt;/</title>");
    expect(subBody).toContain('href="/My%20Notes%20%26%20%3CStuff%3E/a%20b.md"');
    // The encoded href resolves to the file.
    expect((await get("/My%20Notes%20%26%20%3CStuff%3E/a%20b.md")).status).toBe(200);
  });

  it("uses the embedded fallback when no root has a directory template", async () => {
    put("vault.test/a.md");
    const body = await (await get("/", "vault.test", { ...config, exampleDir: undefined })).text();
    expect(body).toContain('href="/a.md"');
    expect(body).not.toContain("/css/directory.css");
    expect(body).toContain("Index of <code>/</code>");
  });

  it("uses a domain's own _templates/directory.eta", async () => {
    put("vault.test/a.md");
    put(
      "vault.test/_templates/directory.eta",
      "custom <%= it.path %>: <% it.entries.forEach(function (e) { %>[<%= e.name %>]<% }) %>",
    );
    const body = await (await get("/")).text();
    expect(body).toBe("custom /: [a.md]");
  });

  it("merges down the cascade, with the most specific root winning", async () => {
    rmSync(join(domainsDir, "vault.test", "config.json"));
    put("default/config.json", { directoryListing: true });
    put("vault.test/Notes/a.md");
    put("other.test/config.json", { directoryListing: false });
    put("other.test/Notes/a.md");
    expect((await get("/Notes/")).status).toBe(200);
    expect((await get("/Notes/", "other.test")).status).toBe(404);
  });
});

describe("resolveInRoots", () => {
  it("returns a directory result only when directoryListing is on", () => {
    put("vault.test/Notes/a.md");
    const root = join(domainsDir, "vault.test");
    expect(resolveInRoots([root], "/Notes/", config)).toEqual({ kind: "notFound" });
    expect(resolveInRoots([root], "/Notes/", { ...config, directoryListing: true })).toEqual({
      kind: "directory",
      dir: join(root, "Notes"),
      root,
      segments: ["Notes"],
    });
  });
});

describe("admin checkbox", () => {
  const auth = `Basic ${Buffer.from("andrew:plainpass").toString("base64")}`;
  const blank = { indexFilename: "", defaultType: "", defaultExtension: "", siteTitle: "" };

  /** POST the form; `checkbox` mimics the template's hidden "off" + checkbox pair. */
  function post(
    checkbox: "checked" | "unchecked" | "absent",
    fields: Record<string, string> = {},
  ): Promise<Response> {
    const pairs = [...Object.entries(blank), ...Object.entries(fields)];
    if (checkbox !== "absent") pairs.push(["directoryListing", "off"]);
    if (checkbox === "checked") pairs.push(["directoryListing", "on"]);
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

  beforeEach(() => {
    put("default/config.json", { admin: { enabled: true, username: "andrew", password: "plainpass" } });
  });

  it("round-trips the setting through the host's config.json", async () => {
    expect(await page()).toContain('<input name="directoryListing" type="checkbox">');

    // Unchecked and inherited false: nothing written.
    expect((await post("unchecked")).status).toBe(303);
    expect(own()).not.toHaveProperty("directoryListing");

    await post("checked");
    expect(own()).toMatchObject({ directoryListing: true });
    expect(await page()).toContain('<input name="directoryListing" type="checkbox" checked>');

    // The host already sets it, so unchecking writes false.
    await post("unchecked");
    expect(own()).toMatchObject({ directoryListing: false });
  });

  it("does not pin an inherited value into the host's file", async () => {
    put("default/config.json", {
      directoryListing: true,
      admin: { enabled: true, username: "andrew", password: "plainpass" },
    });
    expect(await page()).toContain('<input name="directoryListing" type="checkbox" checked>');
    await post("checked", { siteTitle: "T" });
    expect(own()).toEqual({ siteTitle: "T" });
  });

  it("leaves the key alone when the form has no checkbox", async () => {
    put("vault.test/config.json", { directoryListing: true });
    await post("absent");
    expect(own()).toMatchObject({ directoryListing: true });
  });
});
