import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.js";
import type { Config } from "../src/config.js";

let base: string;
let domainsDir: string;
let config: Config;

const login = { username: "andrew", password: "plainpass" };
const AUTH = `Basic ${Buffer.from("andrew:plainpass").toString("base64")}`;
const HOST = "site.test";

const hostDir = (...parts: string[]): string => join(domainsDir, HOST, ...parts);

/** Write `<domainsDir>/<folder>/config.json`. */
function writeConfig(folder: string, content: unknown): void {
  mkdirSync(join(domainsDir, folder), { recursive: true });
  writeFileSync(join(domainsDir, folder, "config.json"), JSON.stringify(content));
}

function writeFile(path: string, content: string): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
}

/** An authenticated request (pass `Authorization: ""` to send none). */
function dav(
  method: string,
  path: string,
  init: { headers?: Record<string, string>; body?: string } = {},
): Promise<Response> {
  const headers: Record<string, string> = { Host: HOST, Authorization: AUTH, ...init.headers };
  if (headers.Authorization === "") delete headers.Authorization;
  return createApp(config).fetch(
    new Request(`http://internal${path}`, { method, headers, body: init.body }),
  );
}

/** A name the server uses for its own temp files, which WebDAV hides. */
const TEMP = ".config.json.0123456789ab.tmp";

/** The `<D:href>` values of a multistatus body, in order. */
async function hrefs(res: Response): Promise<string[]> {
  const body = await res.text();
  return [...body.matchAll(/<D:href>([^<]*)<\/D:href>/g)].map((m) => m[1] ?? "");
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "outpost-webdav-"));
  domainsDir = join(base, "domains");
  mkdirSync(domainsDir);
  config = {
    port: 3000,
    host: "127.0.0.1",
    domainsDir,
    defaultDomain: "default",
    trustForwardedHeaders: true,
    indexFilename: "index",
    defaultType: "text/html",
  };
  // WebDAV on for every host, borrowing the admin login without the admin page.
  writeConfig("default", { admin: login, webdav: { enabled: true } });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  rmSync(base, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("WebDAV availability and auth", () => {
  it("challenges a request without credentials, with no-store", async () => {
    const res = await dav("PROPFIND", "/webdav/", { headers: { Authorization: "" } });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe('Basic realm="Outpost WebDAV", charset="UTF-8"');
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("challenges OPTIONS too, and a wrong password", async () => {
    expect((await dav("OPTIONS", "/webdav", { headers: { Authorization: "" } })).status).toBe(401);
    const wrong = `Basic ${Buffer.from("andrew:nope").toString("base64")}`;
    expect((await dav("GET", "/webdav/", { headers: { Authorization: wrong } })).status).toBe(401);
  });

  it.each([
    ["no webdav block", { admin: login }],
    ["enabled is a string", { admin: login, webdav: { enabled: "true" } }],
    ["no admin credential", { admin: { username: "andrew" }, webdav: { enabled: true } }],
  ])("is off when %s", async (_label, cfg) => {
    writeConfig("default", cfg);
    const res = await dav("PROPFIND", "/webdav/");
    expect(res.status).toBe(404);
    expect(res.headers.get("www-authenticate")).toBeNull();
  });

  it("answers OPTIONS with the DAV classes and allowed methods", async () => {
    const res = await dav("OPTIONS", "/webdav/");
    expect(res.status).toBe(200);
    expect(res.headers.get("dav")).toBe("1, 2");
    expect(res.headers.get("ms-author-via")).toBe("DAV");
    expect(res.headers.get("allow")?.split(", ")).toEqual(
      expect.arrayContaining(["PROPFIND", "PUT", "DELETE", "MKCOL", "COPY", "MOVE", "LOCK", "UNLOCK"]),
    );
  });

  it("returns 405 with Allow for an unknown method", async () => {
    const res = await dav("PATCH", "/webdav/a.txt");
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toContain("PROPFIND");
  });

  it("mounts at a configured path, which shadows site files beneath it", async () => {
    writeConfig(HOST, { webdav: { path: "/files/" } });
    writeFile(hostDir("index.html"), "home page");
    writeFile(hostDir("files", "page.html"), "site page");
    const res = await dav("GET", "/files/index.html");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("home page");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect((await dav("GET", "/files/page.html")).status).toBe(404);
    expect((await dav("PROPFIND", "/webdav/")).status).toBe(404);
  });

  it("stays off when its path holds the admin page, leaving the admin page working", async () => {
    writeConfig("default", { admin: { ...login, enabled: true }, webdav: { enabled: true, path: "/admin" } });
    const res = await dav("PROPFIND", "/admin", { headers: { Authorization: "" } });
    expect(res.headers.get("www-authenticate")).toBe('Basic realm="Outpost admin", charset="UTF-8"');
    expect((await dav("PROPFIND", "/admin/x")).status).toBe(404);
  });
});

describe("PROPFIND", () => {
  beforeEach(() => {
    writeConfig(HOST, { siteTitle: "x" });
    writeFile(hostDir("index.html"), "<h1>hi</h1>");
    writeFile(hostDir("notes", "a b.md"), "# A");
    writeFile(hostDir(".hidden", "x.txt"), "x");
    writeFile(hostDir(TEMP), "{}");
    writeFile(hostDir("notes", ".a b.md.0123456789ab.tmp"), "# half");
    writeFile(hostDir("_templates", "404.eta"), "nope");
  });

  it("lists the folder at Depth 1, hiding config.json and temp files", async () => {
    const res = await dav("PROPFIND", "/webdav/", { headers: { Depth: "1" } });
    expect(res.status).toBe(207);
    expect(res.headers.get("content-type")).toContain("application/xml");
    expect(await hrefs(res)).toEqual([
      "/webdav/",
      "/webdav/.hidden/",
      "/webdav/_templates/",
      "/webdav/index.html",
      "/webdav/notes/",
    ]);
  });

  it.each([["infinity"], ["Infinity"], [undefined]])(
    "walks the whole tree at Depth %s, still hiding config.json and temp files",
    async (depth) => {
      const res = await dav("PROPFIND", "/webdav/", depth === undefined ? {} : { headers: { Depth: depth } });
      expect(res.status).toBe(207);
      expect(await hrefs(res)).toEqual([
        "/webdav/",
        "/webdav/.hidden/",
        "/webdav/.hidden/x.txt",
        "/webdav/_templates/",
        "/webdav/_templates/404.eta",
        "/webdav/index.html",
        "/webdav/notes/",
        "/webdav/notes/a%20b.md",
      ]);
    },
  );

  it("lists a symlink loop once instead of walking it forever", async () => {
    symlinkSync(hostDir("notes"), hostDir("notes", "again"));
    const res = await dav("PROPFIND", "/webdav/notes/");
    expect(await hrefs(res)).toEqual([
      "/webdav/notes/",
      "/webdav/notes/a%20b.md",
      "/webdav/notes/again/",
    ]);
  });

  it("rejects a Depth that is not 0, 1, or infinity", async () => {
    expect((await dav("PROPFIND", "/webdav/", { headers: { Depth: "2" } })).status).toBe(400);
  });

  it("describes only the resource at Depth 0, with its live properties", async () => {
    const res = await dav("PROPFIND", "/webdav/index.html", { headers: { Depth: "0" } });
    const body = await res.text();
    expect(res.status).toBe(207);
    expect([...body.matchAll(/<D:response>/g)]).toHaveLength(1);
    expect(body).toContain("<D:getcontentlength>11</D:getcontentlength>");
    expect(body).toContain("<D:getcontenttype>text/html; charset=utf-8</D:getcontenttype>");
    expect(body).toContain("<D:resourcetype/>");
    expect(body).toMatch(/<D:getetag>&quot;[0-9a-f]+-[0-9a-f]+-[0-9a-f]+&quot;<\/D:getetag>/);
    expect(body).toMatch(/<D:getlastmodified>\w{3}, \d{2} \w{3} \d{4}/);
    expect(body).toContain("<D:creationdate>");
  });

  it("escapes names", async () => {
    const res = await dav("PROPFIND", "/webdav/notes", { headers: { Depth: "1" } });
    const body = await res.text();
    expect(body).toContain("<D:href>/webdav/notes/a%20b.md</D:href>");
    expect(body).toContain("<D:displayname>a b.md</D:displayname>");
  });

  it("404s a hidden or missing resource", async () => {
    expect((await dav("PROPFIND", "/webdav/config.json")).status).toBe(404);
    expect((await dav("PROPFIND", `/webdav/${TEMP}`)).status).toBe(404);
    expect((await dav("PROPFIND", "/webdav/missing")).status).toBe(404);
  });

  it("shows a host with no folder yet as an empty collection", async () => {
    const res = await dav("PROPFIND", "/webdav/", { headers: { Depth: "1", Host: "new.test" } });
    expect(res.status).toBe(207);
    expect(await hrefs(res)).toEqual(["/webdav/"]);
    expect(existsSync(join(domainsDir, "new.test"))).toBe(false);
  });

  it("exposes only the exact host folder, not the cascade", async () => {
    writeFile(join(domainsDir, "default", "shared.html"), "from default");
    expect((await dav("GET", "/webdav/shared.html")).status).toBe(404);
  });
});

describe("reading and writing files", () => {
  it("round-trips PUT and GET as raw bytes, 201 then 204", async () => {
    const created = await dav("PUT", "/webdav/post.md", { body: "# Title\n" });
    expect(created.status).toBe(201);
    const replaced = await dav("PUT", "/webdav/post.md", { body: "# New\n" });
    expect(replaced.status).toBe(204);

    const res = await dav("GET", "/webdav/post.md");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("# New\n");
    expect(res.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(res.headers.get("content-length")).toBe("6");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(readdirSync(hostDir())).toEqual(["post.md"]);
  });

  it("answers HEAD with headers and no body", async () => {
    await dav("PUT", "/webdav/a.txt", { body: "hello" });
    const res = await dav("HEAD", "/webdav/a.txt");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-length")).toBe("5");
    expect(await res.text()).toBe("");
  });

  it("creates the host folder on first write; a missing parent is 409", async () => {
    expect((await dav("PUT", "/webdav/a/b.txt", { body: "x" })).status).toBe(409);
    expect((await dav("PUT", "/webdav/b.txt", { body: "x" })).status).toBe(201);
    expect(readFileSync(hostDir("b.txt"), "utf8")).toBe("x");
  });

  it("refuses PUT on a collection", async () => {
    mkdirSync(hostDir("dir"), { recursive: true });
    expect((await dav("PUT", "/webdav/dir", { body: "x" })).status).toBe(405);
  });

  it("creates collections with MKCOL", async () => {
    expect((await dav("MKCOL", "/webdav/docs")).status).toBe(201);
    expect((await dav("MKCOL", "/webdav/docs")).status).toBe(405);
    expect((await dav("MKCOL", "/webdav/x/y")).status).toBe(409);
    expect((await dav("MKCOL", "/webdav/z", { body: "<x/>" })).status).toBe(415);
    expect(readdirSync(hostDir())).toEqual(["docs"]);
  });

  it("deletes files and whole collections, but not the root", async () => {
    writeFile(hostDir("d", "e", "f.txt"), "x");
    writeFile(hostDir("g.txt"), "x");
    expect((await dav("DELETE", "/webdav/d")).status).toBe(204);
    expect((await dav("DELETE", "/webdav/g.txt")).status).toBe(204);
    expect((await dav("DELETE", "/webdav/g.txt")).status).toBe(404);
    expect((await dav("DELETE", "/webdav/")).status).toBe(403);
    expect(readdirSync(hostDir())).toEqual([]);
  });
});

describe("byte ranges", () => {
  const DIGITS = "0123456789";

  beforeEach(() => {
    writeFile(hostDir("d.txt"), DIGITS);
  });

  it.each([
    ["bytes=2-5", "2345", "bytes 2-5/10"],
    ["bytes=7-", "789", "bytes 7-9/10"],
    ["bytes=-3", "789", "bytes 7-9/10"],
    ["bytes=-50", DIGITS, "bytes 0-9/10"],
    ["bytes=8-99", "89", "bytes 8-9/10"],
  ])("answers %s with 206 and the slice", async (range, body, contentRange) => {
    const res = await dav("GET", "/webdav/d.txt", { headers: { Range: range } });
    expect(res.status).toBe(206);
    expect(await res.text()).toBe(body);
    expect(res.headers.get("content-range")).toBe(contentRange);
    expect(res.headers.get("content-length")).toBe(String(body.length));
    expect(res.headers.get("accept-ranges")).toBe("bytes");
  });

  it.each(["bytes=10-", "bytes=10-20", "bytes=-0"])("answers %s with 416", async (range) => {
    const res = await dav("GET", "/webdav/d.txt", { headers: { Range: range } });
    expect(res.status).toBe(416);
    expect(res.headers.get("content-range")).toBe("bytes */10");
  });

  it.each(["bytes=0-1,4-5", "bytes=5-2", "bytes=-", "items=0-1", "bytes=a-b"])(
    "ignores %s and sends the whole file",
    async (range) => {
      const res = await dav("GET", "/webdav/d.txt", { headers: { Range: range } });
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(DIGITS);
      expect(res.headers.get("content-range")).toBeNull();
    },
  );

  it("honours If-Range only while the ETag still matches", async () => {
    const tag = (await dav("HEAD", "/webdav/d.txt")).headers.get("etag") ?? "";
    const matching = await dav("GET", "/webdav/d.txt", { headers: { Range: "bytes=0-0", "If-Range": tag } });
    expect(matching.status).toBe(206);
    const stale = await dav("GET", "/webdav/d.txt", { headers: { Range: "bytes=0-0", "If-Range": '"old"' } });
    expect(stale.status).toBe(200);
    expect(await stale.text()).toBe(DIGITS);
  });

  it("advertises ranges on HEAD and sends the full length", async () => {
    const res = await dav("HEAD", "/webdav/d.txt", { headers: { Range: "bytes=0-1" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("content-length")).toBe("10");
  });
});

describe("ETags", () => {
  async function propfindEtag(path: string): Promise<string | undefined> {
    const body = await (await dav("PROPFIND", path, { headers: { Depth: "0" } })).text();
    return /<D:getetag>([^<]*)<\/D:getetag>/.exec(body)?.[1]?.replaceAll("&quot;", '"');
  }

  it("returns on PUT the ETag that GET and PROPFIND report", async () => {
    const created = await dav("PUT", "/webdav/n.md", { body: "one" });
    expect(created.status).toBe(201);
    const tag = created.headers.get("etag");
    expect(tag).toMatch(/^"[0-9a-f-]+"$/);
    expect((await dav("GET", "/webdav/n.md")).headers.get("etag")).toBe(tag);
    expect(await propfindEtag("/webdav/n.md")).toBe(tag);

    const replaced = await dav("PUT", "/webdav/n.md", { body: "two" });
    expect(replaced.status).toBe(204);
    expect(replaced.headers.get("etag")).not.toBe(tag);
    expect(await propfindEtag("/webdav/n.md")).toBe(replaced.headers.get("etag"));
  });

  it("changes for a same-size rewrite in the same millisecond", async () => {
    writeFile(hostDir("s.txt"), "aaaa");
    utimesSync(hostDir("s.txt"), 1_700_000_000.2501, 1_700_000_000.2501);
    const before = await propfindEtag("/webdav/s.txt");
    writeFileSync(hostDir("s.txt"), "bbbb");
    utimesSync(hostDir("s.txt"), 1_700_000_000.2504, 1_700_000_000.2504);
    expect(await propfindEtag("/webdav/s.txt")).not.toBe(before);
  });

  it("keeps a file's ETag across MOVE", async () => {
    const tag = (await dav("PUT", "/webdav/m.md", { body: "x" })).headers.get("etag");
    await dav("MOVE", "/webdav/m.md", { headers: { Destination: "/webdav/moved.md" } });
    expect(await propfindEtag("/webdav/moved.md")).toBe(tag);
  });
});

describe("COPY and MOVE", () => {
  beforeEach(() => {
    writeFile(hostDir("a.txt"), "A");
    writeFile(hostDir("b.txt"), "B");
    writeFile(hostDir("dir", "sub", "c.txt"), "C");
  });

  it("moves a file to a new name", async () => {
    const res = await dav("MOVE", "/webdav/a.txt", { headers: { Destination: "http://site.test/webdav/moved.txt" } });
    expect(res.status).toBe(201);
    expect(existsSync(hostDir("a.txt"))).toBe(false);
    expect(readFileSync(hostDir("moved.txt"), "utf8")).toBe("A");
  });

  it("honours Overwrite", async () => {
    const refused = await dav("MOVE", "/webdav/a.txt", { headers: { Destination: "/webdav/b.txt", Overwrite: "F" } });
    expect(refused.status).toBe(412);
    expect(readFileSync(hostDir("b.txt"), "utf8")).toBe("B");
    const replaced = await dav("MOVE", "/webdav/a.txt", { headers: { Destination: "/webdav/b.txt" } });
    expect(replaced.status).toBe(204);
    expect(readFileSync(hostDir("b.txt"), "utf8")).toBe("A");
  });

  it("copies a collection recursively, or only itself at Depth 0", async () => {
    expect((await dav("COPY", "/webdav/dir", { headers: { Destination: "/webdav/deep" } })).status).toBe(201);
    expect(readFileSync(hostDir("deep", "sub", "c.txt"), "utf8")).toBe("C");
    expect(readFileSync(hostDir("dir", "sub", "c.txt"), "utf8")).toBe("C");
    const shallow = await dav("COPY", "/webdav/dir", { headers: { Destination: "/webdav/shallow", Depth: "0" } });
    expect(shallow.status).toBe(201);
    expect(readdirSync(hostDir("shallow"))).toEqual([]);
  });

  it.each([
    ["outside the mount", "http://site.test/a-copy.txt", 403],
    ["on another host", "http://other.test/webdav/a-copy.txt", 502],
    ["escaping with an encoded slash", "/webdav/..%2Fa-copy.txt", 400],
    ["at config.json", "/webdav/config.json", 403],
    ["at a temp file", "/webdav/.a.txt.0123456789ab.tmp", 403],
    ["inside the source", "/webdav/dir/sub/dir", 403],
  ])("refuses a Destination %s", async (_label, destination, status) => {
    const source = destination.includes("/dir/") ? "/webdav/dir" : "/webdav/a.txt";
    const res = await dav("COPY", source, { headers: { Destination: destination } });
    expect(res.status).toBe(status);
    expect(readdirSync(hostDir()).sort()).toEqual(["a.txt", "b.txt", "dir"]);
    expect(existsSync(join(domainsDir, "a-copy.txt"))).toBe(false);
  });

  it("refuses moving a collection onto its own parent", async () => {
    const res = await dav("MOVE", "/webdav/dir/sub", { headers: { Destination: "/webdav/dir" } });
    expect(res.status).toBe(403);
    expect(readFileSync(hostDir("dir", "sub", "c.txt"), "utf8")).toBe("C");
  });
});

describe("hidden files and path safety", () => {
  const secret = JSON.stringify({ siteTitle: "secret" });

  beforeEach(() => {
    writeConfig(HOST, { siteTitle: "secret" });
    writeFile(hostDir(".env"), "TOKEN=1");
  });

  it.each([
    "/webdav/config.json",
    "/webdav/Config.JSON",
    `/webdav/${TEMP}`,
    "/webdav/%2Econfig.json.0123456789ab.tmp",
    "/webdav/sub/.post.md.abcdef012345.tmp",
  ])(
    "404s GET %s",
    async (path) => {
      expect((await dav("GET", path)).status).toBe(404);
    },
  );

  it.each([
    ["PUT", "/webdav/config.json"],
    ["PUT", `/webdav/${TEMP}`],
    ["PUT", "/webdav/sub/.x.0123456789ab.tmp"],
    ["DELETE", "/webdav/config.json"],
    ["MOVE", "/webdav/config.json"],
    ["COPY", `/webdav/${TEMP}`],
    ["LOCK", "/webdav/config.json"],
  ])("refuses %s %s with 403", async (method, path) => {
    const res = await dav(method, path, { body: method === "PUT" ? "{}" : undefined, headers: { Destination: "/webdav/leak.txt" } });
    expect(res.status).toBe(403);
    expect(readFileSync(hostDir("config.json"), "utf8")).toBe(secret);
    expect(existsSync(hostDir("leak.txt"))).toBe(false);
  });

  it("serves other dot-files, which the public site never does", async () => {
    expect(await (await dav("GET", "/webdav/.env")).text()).toBe("TOKEN=1");
  });

  it("round-trips an Obsidian settings folder", async () => {
    expect((await dav("MKCOL", "/webdav/.obsidian")).status).toBe(201);
    expect((await dav("PUT", "/webdav/.obsidian/app.json", { body: '{"a":1}' })).status).toBe(201);
    expect(await (await dav("GET", "/webdav/.obsidian/app.json")).text()).toBe('{"a":1}');
    const listing = await hrefs(await dav("PROPFIND", "/webdav/", { headers: { Depth: "infinity" } }));
    expect(listing).toEqual(["/webdav/", "/webdav/.env", "/webdav/.obsidian/", "/webdav/.obsidian/app.json"]);
    expect(readdirSync(hostDir(".obsidian"))).toEqual(["app.json"]);
  });

  it("allows a nested config.json, which is not domain config", async () => {
    expect((await dav("MKCOL", "/webdav/app")).status).toBe(201);
    expect((await dav("PUT", "/webdav/app/config.json", { body: "{}" })).status).toBe(201);
  });

  it.each([
    ["an encoded slash", "/webdav/..%2Fescape.txt", 400],
    ["an encoded backslash", "/webdav/..%5Cescape.txt", 400],
    ["a NUL byte", "/webdav/escape.txt%00", 400],
    ["malformed percent-encoding", "/webdav/%E0%A4%A", 400],
  ])("rejects %s", async (_label, path, status) => {
    expect((await dav("PUT", path, { body: "x" })).status).toBe(status);
    expect(existsSync(join(domainsDir, "escape.txt"))).toBe(false);
  });

  it.each(["/webdav/../escape.txt", "/webdav/%2e%2e/escape.txt", "/webdav/sub/%2E%2E/%2e%2e/escape.txt"])(
    "never writes outside the host folder for %s",
    async (path) => {
      const res = await dav("PUT", path, { body: "x" });
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(existsSync(join(domainsDir, "escape.txt"))).toBe(false);
      expect(existsSync(hostDir("escape.txt"))).toBe(false);
    },
  );

  it("does not follow a symlink out of the host folder", async () => {
    const outside = join(base, "outside");
    writeFile(join(outside, "secret.txt"), "secret");
    symlinkSync(outside, hostDir("link"));
    symlinkSync(join(outside, "secret.txt"), hostDir("file-link.txt"));

    expect((await dav("GET", "/webdav/link/secret.txt")).status).toBe(404);
    expect((await dav("GET", "/webdav/file-link.txt")).status).toBe(404);
    expect((await dav("PUT", "/webdav/link/new.txt", { body: "x" })).status).toBe(403);
    expect((await dav("DELETE", "/webdav/link/secret.txt")).status).toBe(403);
    expect(readdirSync(outside)).toEqual(["secret.txt"]);

    const listing = await hrefs(await dav("PROPFIND", "/webdav/", { headers: { Depth: "infinity" } }));
    expect(listing).toEqual(["/webdav/", "/webdav/.env"]);
  });
});

describe("read-only mode", () => {
  beforeEach(() => {
    writeConfig(HOST, { webdav: { readOnly: true } });
    writeFile(hostDir("a.txt"), "A");
  });

  it("advertises only read methods", async () => {
    const res = await dav("OPTIONS", "/webdav/");
    expect(res.headers.get("dav")).toBe("1");
    expect(res.headers.get("allow")).toBe("OPTIONS, PROPFIND, GET, HEAD");
  });

  it.each([
    ["PUT", "/webdav/b.txt"],
    ["DELETE", "/webdav/a.txt"],
    ["MKCOL", "/webdav/d"],
    ["MOVE", "/webdav/a.txt"],
    ["COPY", "/webdav/a.txt"],
    ["PROPPATCH", "/webdav/a.txt"],
    ["LOCK", "/webdav/a.txt"],
  ])("refuses %s", async (method, path) => {
    const res = await dav(method, path, { headers: { Destination: "/webdav/c.txt" } });
    expect(res.status).toBe(403);
    expect(readdirSync(hostDir()).sort()).toEqual(["a.txt", "config.json"]);
  });

  it("still reads", async () => {
    expect(await (await dav("GET", "/webdav/a.txt")).text()).toBe("A");
  });
});

describe("locks and properties", () => {
  it("hands out a lock token, creating a missing file", async () => {
    const res = await dav("LOCK", "/webdav/new.txt", {
      body: '<?xml version="1.0"?><D:lockinfo xmlns:D="DAV:"><D:lockscope><D:exclusive/></D:lockscope><D:locktype><D:write/></D:locktype></D:lockinfo>',
    });
    expect(res.status).toBe(201);
    const token = res.headers.get("lock-token");
    expect(token).toMatch(/^<urn:uuid:[0-9a-f-]+>$/);
    expect(await res.text()).toContain(`<D:href>${token?.slice(1, -1)}</D:href>`);
    expect(readFileSync(hostDir("new.txt"), "utf8")).toBe("");

    const refresh = await dav("LOCK", "/webdav/new.txt", { headers: { If: `(${token})` } });
    expect(refresh.status).toBe(200);
    expect(refresh.headers.get("lock-token")).toBe(token);
    expect((await dav("UNLOCK", "/webdav/new.txt", { headers: { "Lock-Token": token ?? "" } })).status).toBe(204);
  });

  it("accepts PROPPATCH and echoes each property", async () => {
    writeFile(hostDir("a.txt"), "A");
    const res = await dav("PROPPATCH", "/webdav/a.txt", {
      body:
        '<?xml version="1.0"?><D:propertyupdate xmlns:D="DAV:" xmlns:Z="urn:schemas-microsoft-com:">' +
        "<D:set><D:prop><Z:Win32LastModifiedTime>Mon, 01 Jan 2024 00:00:00 GMT</Z:Win32LastModifiedTime></D:prop></D:set>" +
        '<D:remove><D:prop><x:tag xmlns:x="urn:x"/></D:prop></D:remove></D:propertyupdate>',
    });
    expect(res.status).toBe(207);
    const body = await res.text();
    expect(body).toContain('<x:Win32LastModifiedTime xmlns:x="urn:schemas-microsoft-com:"/>');
    expect(body).toContain('<x:tag xmlns:x="urn:x"/>');
    expect(body).toContain("HTTP/1.1 200 OK");
  });

  it("rejects a malformed PROPPATCH body", async () => {
    writeFile(hostDir("a.txt"), "A");
    expect((await dav("PROPPATCH", "/webdav/a.txt", { body: "<unclosed>" })).status).toBe(400);
  });
});
