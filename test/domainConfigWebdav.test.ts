import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  loadDomainConfigCascade,
  resolveWebdav,
  writeDomainSettings,
  type AdminConfig,
} from "../src/domainConfig.js";

let dir: string;

/** Create `<dir>/<name>/config.json` holding `content`. */
function root(name: string, content?: unknown): string {
  const folder = join(dir, name);
  mkdirSync(folder, { recursive: true });
  if (content !== undefined) writeFileSync(join(folder, "config.json"), JSON.stringify(content));
  return folder;
}

const login: AdminConfig = { username: "andrew", credential: { kind: "plain", password: "pw" } };
const auth = { username: "andrew", credential: { kind: "plain", password: "pw" } };
const blank = { indexFilename: "", defaultType: "", defaultExtension: "", siteTitle: "" };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "outpost-webdav-cfg-"));
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("webdav block in the config cascade", () => {
  it("merges field by field, most specific root winning, and ignores wrong types", () => {
    const def = root("default", { webdav: { enabled: true, path: "/dav", readOnly: "yes" } });
    const host = root("host.test", { webdav: { readOnly: true, enabled: 1 } });
    expect(loadDomainConfigCascade([host, def]).webdav).toEqual({
      enabled: true,
      path: "/dav",
      readOnly: true,
    });
  });
});

describe("resolveWebdav", () => {
  it("defaults to /webdav, read-write, with the admin login and no admin page", () => {
    expect(resolveWebdav({ enabled: true }, login)).toEqual({ path: "/webdav", readOnly: false, auth });
  });

  it("drops a trailing slash and keeps readOnly", () => {
    expect(resolveWebdav({ enabled: true, path: "/files/", readOnly: true }, login)).toEqual({
      path: "/files",
      readOnly: true,
      auth,
    });
  });

  it.each([
    ["no block", undefined, login],
    ["enabled false", { enabled: false }, login],
    ["no admin block", { enabled: true }, undefined],
    ["no username", { enabled: true }, { credential: login.credential }],
    ["no credential", { enabled: true }, { username: "andrew" }],
    ["a relative path", { enabled: true, path: "webdav" }, login],
    ["the site root", { enabled: true, path: "/" }, login],
    ["a .. segment", { enabled: true, path: "/a/../b" }, login],
    ["a backslash", { enabled: true, path: "/a\\b" }, login],
  ])("is off with %s", (_label, webdav, admin) => {
    expect(resolveWebdav(webdav, admin)).toBeUndefined();
  });

  it.each([
    ["equals the admin path", "/admin", "/admin"],
    ["contains the admin path", "/site", "/site/admin"],
  ])("is off when its path %s", (_label, path, adminPath) => {
    const admin = { ...login, enabled: true, path: adminPath };
    expect(resolveWebdav({ enabled: true, path }, admin)).toBeUndefined();
  });

  it("ignores the admin path when the admin page is off, and paths that merely share a prefix", () => {
    expect(resolveWebdav({ enabled: true, path: "/admin" }, login)?.path).toBe("/admin");
    const admin = { ...login, enabled: true, path: "/adminx" };
    expect(resolveWebdav({ enabled: true, path: "/admin" }, admin)?.path).toBe("/admin");
    expect(resolveWebdav({ enabled: true, path: "/admin/dav" }, { ...admin, path: "/admin" })?.path).toBe("/admin/dav");
  });
});

describe("writeDomainSettings webdav", () => {
  const read = (folder: string): unknown => JSON.parse(readFileSync(join(folder, "config.json"), "utf8"));

  it("sets given keys, removes absent ones, and keeps unknown keys in the block", () => {
    const folder = root("host.test", { webdav: { enabled: true, path: "/old", note: "keep" } });
    writeDomainSettings(folder, blank, { webdav: { readOnly: true } });
    expect(read(folder)).toEqual({ webdav: { readOnly: true, note: "keep" } });
  });

  it("removes a block left empty, and leaves it alone when not given", () => {
    const folder = root("host.test", { webdav: { enabled: false } });
    writeDomainSettings(folder, { ...blank, siteTitle: "T" });
    expect(read(folder)).toEqual({ siteTitle: "T", webdav: { enabled: false } });
    writeDomainSettings(folder, blank, { webdav: {} });
    expect(read(folder)).toEqual({});
  });
});
