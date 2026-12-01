import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createApp } from "../src/app.js";
import { hashPassword } from "../src/auth.js";
import type { Config } from "../src/config.js";

const exampleDir = resolve(__dirname, "..", "domains.example");

let domainsDir: string;
let config: Config;

/** Write `<domainsDir>/<folder>/config.json` (JSON-encoded unless a string). */
function writeConfig(folder: string, content: unknown): void {
  mkdirSync(join(domainsDir, folder), { recursive: true });
  const text = typeof content === "string" ? content : JSON.stringify(content);
  writeFileSync(join(domainsDir, folder, "config.json"), text);
}

const configPath = (host: string): string => join(domainsDir, host, "config.json");
const readJson = (host: string): unknown => JSON.parse(readFileSync(configPath(host), "utf8"));

const auth = (user: string, pass: string): string =>
  `Basic ${Buffer.from(`${user}:${pass}`, "utf8").toString("base64")}`;

function request(
  path: string,
  host: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {},
  app = createApp(config),
): Promise<Response> {
  return app.fetch(
    new Request(`http://internal${path}`, {
      method: init.method ?? "GET",
      headers: { Host: host, ...init.headers },
      body: init.body,
    }),
  );
}

const form = (fields: Record<string, string>): string => new URLSearchParams(fields).toString();
const blankFields = { indexFilename: "", defaultType: "", defaultExtension: "", siteTitle: "" };

/** A same-origin form POST to /admin with the given credentials. */
function post(
  host: string,
  fields: Record<string, string>,
  credentials: [string, string] = ["andrew", "plainpass"],
  headers: Record<string, string> = { Origin: `https://${host}` },
): Promise<Response> {
  return request("/admin", host, {
    method: "POST",
    headers: {
      Authorization: auth(...credentials),
      "Content-Type": "application/x-www-form-urlencoded",
      ...headers,
    },
    body: form({ ...blankFields, ...fields }),
  });
}

const enabledDefault = { enabled: true, username: "andrew", password: "plainpass" };

beforeEach(() => {
  domainsDir = mkdtempSync(join(tmpdir(), "outpost-admin-app-"));
  config = {
    port: 3000,
    host: "127.0.0.1",
    domainsDir,
    defaultDomain: "default",
    trustForwardedHeaders: true,
    indexFilename: "index",
    defaultType: "text/html",
  };
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  rmSync(domainsDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("admin page availability", () => {
  it.each([
    ["no admin block", {}],
    ["enabled is false", { admin: { ...enabledDefault, enabled: false } }],
    ["no username", { admin: { enabled: true, password: "plainpass" } }],
    ["no credential", { admin: { enabled: true, username: "andrew" } }],
  ])("serves /admin normally when %s", async (_label, cfg) => {
    writeConfig("default", cfg);
    const res = await request("/admin", "site.test", {
      headers: { Authorization: auth("andrew", "plainpass") },
    });
    expect(res.status).toBe(404);
    expect(res.headers.get("www-authenticate")).toBeNull();
  });

  it("shadows a real file at the admin path", async () => {
    writeConfig("site.test", { admin: enabledDefault });
    writeFileSync(join(domainsDir, "site.test", "admin.html"), "public page");
    const res = await request("/admin", "site.test");
    expect(res.status).toBe(401);
  });

  it("answers a configured path, with or without a trailing slash; deeper paths fall through", async () => {
    writeConfig("default", { admin: { ...enabledDefault, path: "/manage/" } });
    const headers = { Authorization: auth("andrew", "plainpass") };
    expect((await request("/manage", "site.test", { headers })).status).toBe(200);
    expect((await request("/manage/", "site.test", { headers })).status).toBe(200);
    expect((await request("/manage/x", "site.test", { headers })).status).toBe(404);
    expect((await request("/admin", "site.test", { headers })).status).toBe(404);
  });
});

describe("admin authentication", () => {
  it("challenges a request without credentials", async () => {
    writeConfig("default", { admin: enabledDefault });
    const res = await request("/admin", "site.test");
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe('Basic realm="Outpost admin", charset="UTF-8"');
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("rejects a wrong password and accepts the right one (plaintext)", async () => {
    writeConfig("default", { admin: enabledDefault });
    const wrong = await request("/admin", "site.test", { headers: { Authorization: auth("andrew", "nope") } });
    expect(wrong.status).toBe(401);
    const right = await request("/admin", "site.test", { headers: { Authorization: auth("andrew", "plainpass") } });
    expect(right.status).toBe(200);
    expect(right.headers.get("cache-control")).toBe("no-store");
    expect(await right.text()).toContain("<form");
  });

  it("accepts a hashed credential", async () => {
    writeConfig("default", { admin: { enabled: true, username: "andrew", passwordHash: await hashPassword("hashedpass") } });
    const res = await request("/admin", "site.test", { headers: { Authorization: auth("andrew", "hashedpass") } });
    expect(res.status).toBe(200);
  });

  it("lets a host's passwordHash override the default's plaintext password", async () => {
    writeConfig("default", { admin: enabledDefault });
    writeConfig("site.test", { admin: { passwordHash: await hashPassword("hostpass1") } });
    const old = await request("/admin", "site.test", { headers: { Authorization: auth("andrew", "plainpass") } });
    expect(old.status).toBe(401);
    const host = await request("/admin", "site.test", { headers: { Authorization: auth("andrew", "hostpass1") } });
    expect(host.status).toBe(200);
  });

  it("returns 405 for other methods once authenticated", async () => {
    writeConfig("default", { admin: enabledDefault });
    const res = await request("/admin", "site.test", {
      method: "PUT",
      headers: { Authorization: auth("andrew", "plainpass") },
    });
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("GET, HEAD, POST");
  });
});

describe("admin form", () => {
  it("shows the host's own values as inputs and inherited values as placeholders, escaped", async () => {
    writeConfig("default", { siteTitle: "Inherited <Title>", admin: enabledDefault });
    writeConfig("site.test", { defaultExtension: "md", siteTitle: '"Own" & <b>' });
    const res = await request("/admin", "site.test", { headers: { Authorization: auth("andrew", "plainpass") } });
    const body = await res.text();
    expect(body).toContain('name="siteTitle" type="text" value="&quot;Own&quot; &amp; &lt;b&gt;" placeholder="Inherited &lt;Title&gt;"');
    expect(body).toContain('name="defaultExtension" type="text" value="md" placeholder=""');
    expect(body).toContain('name="indexFilename" type="text" value="" placeholder="index"');
    expect(body).toContain(`${configPath("site.test")}</code>.`);
  });

  it("says the host file will be created when it does not exist", async () => {
    writeConfig("default", { admin: enabledDefault });
    const res = await request("/admin", "site.test", { headers: { Authorization: auth("andrew", "plainpass") } });
    expect(await res.text()).toContain("(will be created)");
  });

  it("uses the styled admin template from the cascade", async () => {
    writeConfig("default", { admin: enabledDefault });
    const app = createApp({ ...config, exampleDir });
    const res = await request("/admin", "site.test", { headers: { Authorization: auth("andrew", "plainpass") } }, app);
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body.match(/<link rel="stylesheet"[^>]*>/g)).toEqual([
      '<link rel="stylesheet" href="/css/site.css">',
      '<link rel="stylesheet" href="/css/admin.css">',
    ]);
  });
});

describe("admin save", () => {
  it("creates the host's config.json for a host inheriting admin from default", async () => {
    writeConfig("default", { admin: enabledDefault });
    const res = await post("site.test", { siteTitle: "  New Title  ", defaultExtension: ".MD" });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/admin?done=saved");
    expect(readJson("site.test")).toEqual({ siteTitle: "New Title", defaultExtension: "md" });
    expect(readJson("default")).toEqual({ admin: enabledDefault });

    const after = await request("/admin?done=saved", "site.test", { headers: { Authorization: auth("andrew", "plainpass") } });
    expect(await after.text()).toContain("Settings saved.");
  });

  it("applies saved settings to the site", async () => {
    writeConfig("default", { admin: enabledDefault });
    writeFileSync(join(domainsDir, "default", "notitle.md"), "no heading here\n");
    await post("site.test", { siteTitle: "Saved Title" });
    const res = await request("/notitle.md", "site.test");
    expect(await res.text()).toContain("<title>Saved Title</title>");
  });

  it("deletes emptied keys, keeps unknown keys, and replaces the password", async () => {
    writeConfig("site.test", { siteTitle: "Old", custom: [1, 2], admin: enabledDefault });
    const res = await post("site.test", { indexFilename: "main", newPassword: "brandnew1", confirmPassword: "brandnew1" });
    expect(res.status).toBe(303);

    const saved = readJson("site.test") as { admin: Record<string, unknown> };
    expect(saved).toMatchObject({ indexFilename: "main", custom: [1, 2] });
    expect(saved).not.toHaveProperty("siteTitle");
    expect(saved.admin).toMatchObject({ enabled: true, username: "andrew" });
    expect(saved.admin).not.toHaveProperty("password");
    expect(saved.admin.passwordHash).toMatch(/^scrypt\$/);

    const old = await request("/admin", "site.test", { headers: { Authorization: auth("andrew", "plainpass") } });
    expect(old.status).toBe(401);
    const fresh = await request("/admin", "site.test", { headers: { Authorization: auth("andrew", "brandnew1") } });
    expect(fresh.status).toBe(200);
  });

  it.each([
    ["a foreign Origin", { Origin: "https://evil.test" }],
    ["an opaque Origin", { Origin: "null" }],
    ["no Origin and a cross-site fetch", { "Sec-Fetch-Site": "cross-site" }],
    ["no Origin or Sec-Fetch-Site", {}],
  ])("rejects a POST with %s", async (_label, headers) => {
    writeConfig("default", { admin: enabledDefault });
    const res = await post("site.test", { siteTitle: "Hijacked" }, undefined, headers);
    expect(res.status).toBe(403);
    expect(existsSync(configPath("site.test"))).toBe(false);
  });

  it("accepts a POST without Origin when Sec-Fetch-Site is same-origin", async () => {
    writeConfig("default", { admin: enabledDefault });
    const res = await post("site.test", { siteTitle: "Ok" }, undefined, { "Sec-Fetch-Site": "same-origin" });
    expect(res.status).toBe(303);
  });

  it("rejects a POST without credentials before checking anything else", async () => {
    writeConfig("default", { admin: enabledDefault });
    const res = await post("site.test", { siteTitle: "X" }, ["andrew", "wrong"]);
    expect(res.status).toBe(401);
    expect(existsSync(configPath("site.test"))).toBe(false);
  });

  it.each([
    ["an invalid default extension", { defaultExtension: "m-d" }, "letters and digits"],
    ["mismatched passwords", { newPassword: "abcdefgh", confirmPassword: "abcdefgX" }, "do not match"],
    ["a short password", { newPassword: "short", confirmPassword: "short" }, "at least 8"],
    ["a control character", { siteTitle: "a\u0007b" }, "control characters"],
  ])("re-renders with 400 for %s and writes nothing", async (_label, fields, message) => {
    writeConfig("default", { admin: enabledDefault });
    const res = await post("site.test", fields);
    expect(res.status).toBe(400);
    expect(await res.text()).toContain(message);
    expect(existsSync(configPath("site.test"))).toBe(false);
  });

  it("rejects a body missing the form fields instead of clearing every key", async () => {
    writeConfig("site.test", { siteTitle: "Keep", admin: enabledDefault });
    const res = await request("/admin", "site.test", {
      method: "POST",
      headers: { Authorization: auth("andrew", "plainpass"), Origin: "https://site.test" },
    });
    expect(res.status).toBe(400);
    expect(readJson("site.test")).toEqual({ siteTitle: "Keep", admin: enabledDefault });
  });

  it("returns 500 and leaves a malformed host config.json untouched", async () => {
    writeConfig("default", { admin: enabledDefault });
    writeConfig("site.test", "{ broken");
    const res = await post("site.test", { siteTitle: "X" });
    expect(res.status).toBe(500);
    expect(await res.text()).toContain("not valid JSON");
    expect(readFileSync(configPath("site.test"), "utf8")).toBe("{ broken");
  });

  it("never serves config.json, even with an admin block", async () => {
    writeConfig("site.test", { admin: enabledDefault });
    const res = await request("/config.json", "site.test", { headers: { Authorization: auth("andrew", "plainpass") } });
    expect(res.status).toBe(404);
  });
});

describe("admin WebDAV settings", () => {
  const get = async (host = "site.test"): Promise<string> =>
    (await request("/admin", host, { headers: { Authorization: auth("andrew", "plainpass") } })).text();

  it("shows WebDAV off by default, with the default path as placeholder and no URL", async () => {
    writeConfig("default", { admin: enabledDefault });
    const body = await get();
    expect(body).toContain('<input name="webdavEnabled" type="checkbox">');
    expect(body).toContain('name="webdavPath" type="text" value="" placeholder="/webdav"');
    expect(body).not.toContain("Connect to");
  });

  it("turns WebDAV on for the host only, then shows its URL and serves it", async () => {
    writeConfig("default", { admin: enabledDefault });
    const res = await post("site.test", { webdavPath: "", webdavEnabled: "on", webdavReadOnly: "on" });
    expect(res.status).toBe(303);
    expect(readJson("site.test")).toEqual({ webdav: { enabled: true, readOnly: true } });

    const body = await get();
    expect(body).toContain('<input name="webdavEnabled" type="checkbox" checked>');
    expect(body).toContain("Connect to <code>http://site.test/webdav/</code>");
    const dav = await request("/webdav/", "site.test", {
      method: "PROPFIND",
      headers: { Authorization: auth("andrew", "plainpass") },
    });
    expect(dav.status).toBe(207);
    expect((await request("/webdav/", "other.test", { method: "PROPFIND" })).status).toBe(404);
  });

  it("writes a custom path, and an empty path removes it again", async () => {
    writeConfig("site.test", { admin: enabledDefault, webdav: { enabled: true } });
    await post("site.test", { webdavEnabled: "on", webdavPath: " /files/ " });
    expect(readJson("site.test")).toMatchObject({ webdav: { enabled: true, path: "/files/" } });
    expect(await get()).toContain("Connect to <code>http://site.test/files/</code>");
    await post("site.test", { webdavEnabled: "on", webdavPath: "" });
    expect(readJson("site.test")).toMatchObject({ webdav: { enabled: true } });
    expect(readJson("site.test")).not.toHaveProperty("webdav.path");
  });

  it("does not pin inherited values on an unrelated save, but records turning them off", async () => {
    writeConfig("default", { admin: enabledDefault, webdav: { enabled: true, path: "/dav" } });
    expect(await get()).toContain('placeholder="/dav"');
    await post("site.test", { siteTitle: "T", webdavEnabled: "on", webdavPath: "" });
    expect(readJson("site.test")).toEqual({ siteTitle: "T" });

    await post("site.test", { siteTitle: "T", webdavPath: "" });
    expect(readJson("site.test")).toEqual({ siteTitle: "T", webdav: { enabled: false } });
    expect(await get()).not.toContain("Connect to");
  });

  it("leaves the webdav block alone when the form has no WebDAV section", async () => {
    writeConfig("site.test", { admin: enabledDefault, webdav: { enabled: true } });
    await post("site.test", { siteTitle: "T" });
    expect(readJson("site.test")).toMatchObject({ webdav: { enabled: true } });
  });

  it.each([
    ["an invalid path", { webdavEnabled: "on", webdavPath: "dav" }, "must start with /"],
    ["the admin path", { webdavEnabled: "on", webdavPath: "/admin" }, "must not contain the admin page"],
  ])("re-renders with 400 for %s and writes nothing", async (_label, fields, message) => {
    writeConfig("default", { admin: enabledDefault });
    const res = await post("site.test", fields);
    expect(res.status).toBe(400);
    const body = await res.text();
    expect(body).toContain(message);
    expect(body).toContain(`value="${fields.webdavPath}"`);
    expect(existsSync(configPath("site.test"))).toBe(false);
  });

  it("renders the WebDAV section in the styled template", async () => {
    writeConfig("default", { admin: enabledDefault, webdav: { enabled: true } });
    const app = createApp({ ...config, exampleDir });
    const res = await request("/admin", "site.test", { headers: { Authorization: auth("andrew", "plainpass") } }, app);
    const body = await res.text();
    expect(body).toContain('href="/css/admin.css"');
    expect(body).toContain('<input name="webdavEnabled" type="checkbox" checked>');
    expect(body).toContain("Connect to <code>http://site.test/webdav/</code>");
  });
});
