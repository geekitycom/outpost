import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp, { type Metadata } from "sharp";
import { tempPathFor } from "./domainConfig.js";

/** The icon files the layout links, generated together and reset together. */
export const FAVICON_FILES = [
  "favicon.ico",
  "favicon-16x16.png",
  "favicon-32x32.png",
  "apple-touch-icon.png",
  "android-chrome-192x192.png",
  "android-chrome-512x512.png",
  "site.webmanifest",
] as const;
export type FaviconFile = (typeof FAVICON_FILES)[number];

/** Largest upload the admin page accepts. */
export const MAX_FAVICON_BYTES = 5 * 1024 * 1024;
/** Smallest longer side, in pixels, for a raster upload. */
export const MIN_FAVICON_SIDE = 512;

const ACCEPTED_FORMATS = new Set(["png", "jpeg", "webp", "gif", "svg"]);
const MASTER_SIZE = 512;
const ICO_SIZES = [16, 32, 48];
const TRANSPARENT = { r: 0, g: 0, b: 0, alpha: 0 };

export type FaviconResult =
  | { ok: true; files: Map<FaviconFile, Buffer> }
  | { ok: false; error: string };

/**
 * Build the full icon set from one uploaded image, in memory. The format is
 * detected from the bytes. A non-square image is centered on a transparent
 * square. `name` fills the web manifest's `name` and `short_name`.
 */
export async function generateFavicons(input: Uint8Array, name: string): Promise<FaviconResult> {
  let meta: Metadata;
  try {
    meta = await sharp(input).metadata();
  } catch {
    return { ok: false, error: "The file is not an image Outpost can read." };
  }
  if (meta.format === undefined || !ACCEPTED_FORMATS.has(meta.format)) {
    return { ok: false, error: "Upload a PNG, JPEG, WebP, GIF, or SVG image." };
  }
  const longer = Math.max(meta.width, meta.height);
  if (meta.format !== "svg" && longer < MIN_FAVICON_SIDE) {
    return {
      ok: false,
      error: `The image is ${meta.width}×${meta.height}. Upload one at least ${MIN_FAVICON_SIDE} pixels on its longer side.`,
    };
  }

  try {
    // Render an SVG at the density that makes its longer side MASTER_SIZE.
    const density = meta.format === "svg" ? Math.max(1, (72 * MASTER_SIZE) / longer) : undefined;
    const master = await sharp(input, { density })
      .rotate()
      .resize(MASTER_SIZE, MASTER_SIZE, { fit: "contain", background: TRANSPARENT })
      .png()
      .toBuffer();
    const png = (size: number) => sharp(master).resize(size, size).png().toBuffer();

    const icoImages = await Promise.all(ICO_SIZES.map(async (size) => ({ size, data: await png(size) })));
    const files = new Map<FaviconFile, Buffer>([
      ["favicon.ico", buildIco(icoImages)],
      ["favicon-16x16.png", icoImages[0]!.data],
      ["favicon-32x32.png", icoImages[1]!.data],
      // iOS shows transparency as black, so flatten the touch icon onto white.
      [
        "apple-touch-icon.png",
        await sharp(master).resize(180, 180).flatten({ background: "#ffffff" }).png().toBuffer(),
      ],
      ["android-chrome-192x192.png", await png(192)],
      ["android-chrome-512x512.png", master],
      ["site.webmanifest", Buffer.from(manifest(name))],
    ]);
    return { ok: true, files };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `Could not process the image: ${message}` };
  }
}

/** The bundled `site.webmanifest` shape, with the site's name filled in. */
function manifest(name: string): string {
  return JSON.stringify({
    name,
    short_name: name,
    icons: [
      { src: "/android-chrome-192x192.png", sizes: "192x192", type: "image/png" },
      { src: "/android-chrome-512x512.png", sizes: "512x512", type: "image/png" },
    ],
    theme_color: "#ffffff",
    background_color: "#ffffff",
    display: "standalone",
  });
}

/** An ICO container that embeds each image as PNG, which every current browser reads. */
export function buildIco(images: { size: number; data: Buffer }[]): Buffer {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);

  let offset = 6 + 16 * images.length;
  const entries = images.map(({ size, data }) => {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size >= 256 ? 0 : size, 0);
    entry.writeUInt8(size >= 256 ? 0 : size, 1);
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(data.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += data.length;
    return entry;
  });
  return Buffer.concat([header, ...entries, ...images.map(({ data }) => data)]);
}

/** Write each icon into `folder`, each by temp file and rename. */
export function writeFavicons(folder: string, files: Map<FaviconFile, Buffer>): void {
  mkdirSync(folder, { recursive: true });
  for (const [name, data] of files) {
    const file = join(folder, name);
    const tmp = tempPathFor(file);
    try {
      writeFileSync(tmp, data, { mode: 0o644 });
      renameSync(tmp, file);
    } catch (err) {
      rmSync(tmp, { force: true });
      throw err;
    }
  }
}

/** Delete the icon files from `folder`; missing files are fine. */
export function removeFavicons(folder: string): void {
  for (const name of FAVICON_FILES) rmSync(join(folder, name), { force: true });
}

/** The icon files `folder` holds itself, not through the cascade. */
export function presentFavicons(folder: string): FaviconFile[] {
  return FAVICON_FILES.filter((name) => existsSync(join(folder, name)));
}
