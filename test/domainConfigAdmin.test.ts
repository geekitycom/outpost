import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  loadDomainConfigCascade,
  resolveAdmin,
  writeDomainSettings,
} from "../src/domainConfig.js";

let dir: string;

/** Create `<dir>/<name>/config.json` holding `content` (JSON-encoded unless a string). */
function root(name: string, content?: unknown): string {
  const folder = join(dir, name);
  mkdirSync(folder, { recursive: true });
  if (content !== undefined) {
    const text = typeof content === "string" ? content : JSON.stringify(content);
    writeFileSync(join(folder, "config.json"), text);
  }
  return folder;
}

const readJson = (folder: string): unknown =>
  JSON.parse(readFileSync(join(folder, "config.json"), "utf8"));

const blank = { indexFilename: "", defaultType: "", defaultExtension: "", siteTitle: "" };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "outpost-admin-cfg-"));
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("admin block in the config cascade", () => {
  it("merges admin field by field, most specific root winning", () => {
    const def = root("default", {
      admin: { enabled: true, path: "/manage", username: "andrew", password: "plaintext" },
    });
    const host = root("host.test", { admin: { passwordHash: "scrypt$1$1$1$YQ==$Yg==" } });
    expect(loadDomainConfigCascade([host, def]).admin).toEqual({
      enabled: true,
      path: "/manage",
      username: "andrew",
      credential: { kind: "hash", hash: "scrypt$1$1$1$YQ==$Yg==" },
    });
  });

  it("lets a host's plaintext password replace an inherited hash, as one credential", () => {
    const def = root("default", { admin: { enabled: true, username: "a", passwordHash: "h" } });
    const host = root("host.test", { admin: { password: "p" } });
    expect(loadDomainConfigCascade([host, def]).admin?.credential).toEqual({
      kind: "plain",
      password: "p",
    });
  });

  it("prefers passwordHash over password within one file", () => {
    const only = root("one", { admin: { password: "p", passwordHash: "h" } });
    expect(loadDomainConfigCascade([only]).admin?.credential).toEqual({ kind: "hash", hash: "h" });
  });

  it("lets a host disable an admin page the default enables", () => {
    const def = root("default", { admin: { enabled: true, username: "a", password: "p" } });
    const host = root("host.test", { admin: { enabled: false } });
    expect(resolveAdmin(loadDomainConfigCascade([host, def]).admin)).toBeUndefined();
  });

  it("ignores non-boolean enabled and non-object admin values", () => {
    const strEnabled = root("s", { admin: { enabled: "true", username: "a", password: "p" } });
    expect(resolveAdmin(loadDomainConfigCascade([strEnabled]).admin)).toBeUndefined();
    const notObject = root("n", { admin: "yes" });
    expect(loadDomainConfigCascade([notObject]).admin).toBeUndefined();
  });
});

describe("resolveAdmin", () => {
  const base = { enabled: true, username: "a", credential: { kind: "plain", password: "p" } } as const;

  it("is undefined when disabled or missing username / credential", () => {
    expect(resolveAdmin(undefined)).toBeUndefined();
    expect(resolveAdmin({ ...base, enabled: false })).toBeUndefined();
    expect(resolveAdmin({ enabled: true, credential: base.credential })).toBeUndefined();
    expect(resolveAdmin({ enabled: true, username: "a" })).toBeUndefined();
  });

  it("defaults the path to /admin and strips a trailing slash", () => {
    expect(resolveAdmin(base)?.path).toBe("/admin");
    expect(resolveAdmin({ ...base, path: "/manage/" })?.path).toBe("/manage");
  });

  it.each(["/", "admin", "/a/../b", "/a//b", "/a\\b"])("rejects unsafe path %j", (path) => {
    expect(resolveAdmin({ ...base, path })).toBeUndefined();
  });
});

describe("writeDomainSettings", () => {
  it("creates the folder and file when absent", () => {
    const folder = join(dir, "new.test");
    writeDomainSettings(folder, { ...blank, siteTitle: "Hello" });
    expect(readJson(folder)).toEqual({ siteTitle: "Hello" });
    expect(readFileSync(join(folder, "config.json"), "utf8")).toBe('{\n  "siteTitle": "Hello"\n}\n');
  });

  it("preserves unknown keys and other admin fields, deletes emptied keys, swaps password for hash", () => {
    const folder = root("host.test", {
      siteTitle: "Old",
      defaultType: "text/plain",
      custom: { keep: 1 },
      admin: { enabled: true, username: "a", password: "plain", extra: "x" },
    });
    writeDomainSettings(folder, { ...blank, indexFilename: "main" }, { passwordHash: "scrypt$new" });
    expect(readJson(folder)).toEqual({
      indexFilename: "main",
      custom: { keep: 1 },
      admin: { enabled: true, username: "a", extra: "x", passwordHash: "scrypt$new" },
    });
  });

  it("leaves admin untouched when no new password is given", () => {
    const folder = root("host.test", { admin: { password: "plain" } });
    writeDomainSettings(folder, blank);
    expect(readJson(folder)).toEqual({ admin: { password: "plain" } });
  });

  it.each([
    ["invalid JSON", "{ not json"],
    ["a non-object", "[1, 2]"],
  ])("throws and leaves the file untouched when it holds %s", (_label, content) => {
    const folder = root("host.test", content);
    expect(() => writeDomainSettings(folder, { ...blank, siteTitle: "X" })).toThrow();
    expect(readFileSync(join(folder, "config.json"), "utf8")).toBe(content);
    expect(readdirSync(folder)).toEqual(["config.json"]);
  });
});
