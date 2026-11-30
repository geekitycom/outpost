import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import sharp from "sharp";
import { createApp } from "../src/app.js";
import type { Config } from "../src/config.js";

const exampleDir = resolve(__dirname, "..", "domains.example");
const HOST = "site.test";
const ICONS = [
  "favicon.ico",
  "favicon-16x16.png",
  "favicon-32x32.png",
  "apple-touch-icon.png",
  "android-chrome-192x192.png",
  "android-chrome-512x512.png",
  "site.webmanifest",
];
const PNG_SIZES: Record<string, number> = {
  "favicon-16x16.png": 16,
  "favicon-32x32.png": 32,
  "apple-touch-icon.png": 180,
  "android-chrome-192x192.png": 192,
  "android-chrome-512x512.png": 512,
};

let domainsDir: string;
let config: Config;
const hostDir = (): string => join(domainsDir, HOST);

const AUTH = `Basic ${Buffer.from("andrew:plainpass").toString("base64")}`;

function request(path: string, init: RequestInit & { headers?: Record<string, string> } = {}) {
  return createApp(config).fetch(
    new Request(`http://internal${path}`, { ...init, headers: { Host: HOST, ...init.headers } }),
  );
}

/** A same-origin multipart POST to /admin. */
function post(
  fields: Record<string, string | Blob>,
  headers: Record<string, string> = { Authorization: AUTH, Origin: `https://${HOST}` },
) {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.append(key, value);
  return request("/admin", { method: "POST", headers, body });
}

const upload = (image: Buffer, type = "image/png") =>
  post({ action: "favicon", image: new Blob([new Uint8Array(image)], { type }) });

/** A solid-colour opaque image of the given size. */
const solid = (width: number, height: number, format: "png" | "jpeg" | "webp" | "gif" = "png") =>
  sharp({ create: { width, height, channels: 4, background: { r: 200, g: 30, b: 30, alpha: 1 } } })
    .toFormat(format)
    .toBuffer();

const fetchBytes = async (path: string) => Buffer.from(await (await request(path)).arrayBuffer());

beforeEach(() => {
  domainsDir = mkdtempSync(join(tmpdir(), "outpost-favicon-"));
  config = {
    port: 3000,
    host: "127.0.0.1",
    domainsDir,
    defaultDomain: "default",
    trustForwardedHeaders: true,
    indexFilename: "index",
    defaultType: "text/html",
    exampleDir,
  };
  mkdirSync(join(domainsDir, "default"), { recursive: true });
  writeFileSync(
    join(domainsDir, "default", "config.json"),
    JSON.stringify({ siteTitle: "Andrew's Outpost", admin: { enabled: true, username: "andrew", password: "plainpass" } }),
  );
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  rmSync(domainsDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("admin favicon upload", () => {
  it("writes the full icon set to the host folder and serves it", async () => {
    const res = await upload(await solid(600, 600));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/admin?done=icons");

    for (const [name, size] of Object.entries(PNG_SIZES)) {
      const meta = await sharp(join(hostDir(), name)).metadata();
      expect([name, meta.format, meta.width, meta.height]).toEqual([name, "png", size, size]);
    }
    const manifest = JSON.parse(readFileSync(join(hostDir(), "site.webmanifest"), "utf8"));
    expect(manifest).toMatchObject({
      name: "Andrew's Outpost",
      short_name: "Andrew's Outpost",
      display: "standalone",
      icons: [{ src: "/android-chrome-192x192.png" }, { src: "/android-chrome-512x512.png" }],
    });
    // No temp files are left behind.
    expect(readdirSync(hostDir()).sort()).toEqual([...ICONS].sort());

    expect(await fetchBytes("/favicon-32x32.png")).toEqual(readFileSync(join(hostDir(), "favicon-32x32.png")));
    const page = await (await request("/admin?done=icons", { headers: { Authorization: AUTH } })).text();
    expect(page).toContain("Icons updated.");
    expect(page).toContain("uses its own icons");
  });

  it("writes an ICO that holds 16, 32, and 48 pixel PNGs", async () => {
    await upload(await solid(512, 512));
    const ico = readFileSync(join(hostDir(), "favicon.ico"));
    expect([ico.readUInt16LE(0), ico.readUInt16LE(2), ico.readUInt16LE(4)]).toEqual([0, 1, 3]);
    const sizes = [];
    for (let i = 0; i < 3; i++) {
      const entry = 6 + 16 * i;
      const length = ico.readUInt32LE(entry + 8);
      const offset = ico.readUInt32LE(entry + 12);
      const meta = await sharp(ico.subarray(offset, offset + length)).metadata();
      expect([ico[entry], ico[entry + 1]]).toEqual([meta.width, meta.height]);
      sizes.push(meta.width);
    }
    expect(sizes).toEqual([16, 32, 48]);
  });

  it("falls back to the host name for the manifest when no site title is set", async () => {
    writeFileSync(
      join(domainsDir, "default", "config.json"),
      JSON.stringify({ admin: { enabled: true, username: "andrew", password: "plainpass" } }),
    );
    await upload(await solid(512, 512));
    expect(JSON.parse(readFileSync(join(hostDir(), "site.webmanifest"), "utf8")).name).toBe(HOST);
  });

  it.each(["jpeg", "webp", "gif"] as const)("accepts %s by content, whatever the declared type", async (format) => {
    expect((await upload(await solid(512, 512, format), "application/octet-stream")).status).toBe(303);
    expect((await sharp(join(hostDir(), "android-chrome-512x512.png")).metadata()).width).toBe(512);
  });

  it("renders a small SVG at full size", async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="8" fill="#08f"/></svg>');
    expect((await upload(svg, "image/svg+xml")).status).toBe(303);
    const { data, info } = await sharp(join(hostDir(), "android-chrome-512x512.png")).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([512, 512]);
    // The centre pixel is the circle's colour.
    const centre = (256 * 512 + 256) * info.channels;
    expect([...data.subarray(centre, centre + 3)]).toEqual([0, 0x88, 0xff]);
  });

  it("centres a non-square image on a transparent square, and a white one for Apple", async () => {
    await upload(await solid(1024, 512));
    const pixel = async (name: string, x: number, y: number) => {
      const { data, info } = await sharp(join(hostDir(), name)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const at = (y * info.width + x) * info.channels;
      return [...data.subarray(at, at + 4)];
    };
    expect(await pixel("android-chrome-512x512.png", 256, 10)).toEqual([0, 0, 0, 0]);
    expect(await pixel("android-chrome-512x512.png", 256, 256)).toEqual([200, 30, 30, 255]);
    expect(await pixel("apple-touch-icon.png", 90, 5)).toEqual([255, 255, 255, 255]);
  });

  it.each([
    ["a raster image under 512 pixels", () => solid(256, 256), "at least 512 pixels"],
    ["a file that is not an image", async () => Buffer.from("hello, not an image"), "not an image"],
  ])("rejects %s and writes nothing", async (_label, make, message) => {
    const res = await upload(await make());
    expect(res.status).toBe(400);
    expect(await res.text()).toContain(message);
    expect(existsSync(hostDir())).toBe(false);
  });

  it("rejects an upload over 5 MB without writing", async () => {
    const res = await upload(Buffer.alloc(5 * 1024 * 1024 + 1));
    expect(res.status).toBe(413);
    expect(await res.text()).toContain("larger than 5 MB");
    expect(existsSync(hostDir())).toBe(false);
  });

  it("rejects a body whose declared length is over the limit before reading it", async () => {
    const res = await request("/admin", {
      method: "POST",
      headers: {
        Authorization: AUTH,
        Origin: `https://${HOST}`,
        "Content-Type": "multipart/form-data; boundary=x",
        "Content-Length": String(6 * 1024 * 1024),
      },
      body: "--x--",
    });
    expect(res.status).toBe(413);
  });

  it("requires a file", async () => {
    const res = await post({ action: "favicon" });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("Choose an image");
  });

  it("requires authentication", async () => {
    const res = await post({ action: "favicon", image: new Blob([await solid(512, 512)]) }, { Origin: `https://${HOST}` });
    expect(res.status).toBe(401);
    expect(existsSync(hostDir())).toBe(false);
  });

  it("rejects a cross-origin upload", async () => {
    const res = await post(
      { action: "favicon", image: new Blob([await solid(512, 512)]) },
      { Authorization: AUTH, Origin: "https://evil.test" },
    );
    expect(res.status).toBe(403);
    expect(existsSync(hostDir())).toBe(false);
  });
});

describe("admin favicon reset", () => {
  it("deletes only the icon files, and the defaults are served again", async () => {
    const defaultIcon = await fetchBytes("/favicon-32x32.png");
    await upload(await solid(512, 512));
    writeFileSync(join(hostDir(), "config.json"), "{}");
    writeFileSync(join(hostDir(), "note.md"), "# Note");
    expect(await fetchBytes("/favicon-32x32.png")).not.toEqual(defaultIcon);

    const res = await post({ action: "favicon-reset", confirmReset: "on" });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/admin?done=icons-reset");
    expect(readdirSync(hostDir()).sort()).toEqual(["config.json", "note.md"]);
    expect(await fetchBytes("/favicon-32x32.png")).toEqual(defaultIcon);
    const page = await (await request("/admin?done=icons-reset", { headers: { Authorization: AUTH } })).text();
    expect(page).toContain("Icons reset to the defaults.");
    expect(page).toContain("inherited default icons");
  });

  it("needs the confirmation box", async () => {
    await upload(await solid(512, 512));
    const res = await post({ action: "favicon-reset" });
    expect(res.status).toBe(400);
    expect(readdirSync(hostDir())).toHaveLength(ICONS.length);
  });

  it("succeeds when the host has no icons of its own", async () => {
    expect((await post({ action: "favicon-reset", confirmReset: "on" })).status).toBe(303);
  });

  it("rejects a cross-origin reset", async () => {
    await upload(await solid(512, 512));
    const res = await post({ action: "favicon-reset", confirmReset: "on" }, { Authorization: AUTH, Origin: "https://evil.test" });
    expect(res.status).toBe(403);
    expect(readdirSync(hostDir())).toHaveLength(ICONS.length);
  });
});

describe("admin icons section", () => {
  it.each([
    ["styled template", exampleDir],
    ["fallback template", undefined],
  ])("shows both forms in the %s", async (_label, dir) => {
    config.exampleDir = dir;
    const page = await (await request("/admin", { headers: { Authorization: AUTH } })).text();
    expect(page).toContain('enctype="multipart/form-data"');
    expect(page).toContain('value="favicon"');
    expect(page).toContain('value="favicon-reset"');
    expect(page).toMatch(/src="\/favicon-32x32\.png\?v=\d/);
  });
});
