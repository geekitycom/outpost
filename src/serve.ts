import { readFile } from "node:fs/promises";
import { statSync } from "node:fs";
import type { EffectiveConfig } from "./domainConfig.js";
import { contentTypeForExtension, effectiveExtension } from "./mime.js";
import { renderMarkdown } from "./render/markdown.js";
import { renderOpml } from "./render/opml.js";
import { renderBase } from "./bases/render.js";

/**
 * The slice of request info that renderers need for content negotiation
 * (§3.3): the `Accept` header and the `?format` query value. Kept tiny and
 * framework-agnostic so `serveFile` doesn't depend on Hono and tests can call
 * it directly. The caller (app.ts) fills it from the Hono context.
 */
export interface ServeRequest {
  /** Raw `Accept` header value, if any. */
  accept?: string | undefined;
  /** Value of the `?format=` query parameter, if any. */
  format?: string | undefined;
  /** The site's origin (`https://host`), for absolute URLs in raw Markdown. */
  origin?: string | undefined;
  /** The request's URL path, as received; with `origin`, the page's URL. */
  path?: string | undefined;
}

/**
 * Read a resolved file and return a web `Response` with the right Content-Type.
 *
 * Dispatch by extension so renderers slot in without the caller caring: `.md`
 * and `.opml` parse and wrap their content in a self-contained HTML template,
 * and both honor raw-source content negotiation (needs `request`). Every
 * other extension is served as-is with a MIME derived from the extension. `.js`
 * is served as static `text/javascript`, never executed.
 *
 * Files are buffered fully (fine for the MVP; streaming large binaries is a §11
 * nice-to-have).
 *
 * `roots` are the resolution roots threaded to the `.md`/`.opml` renderers so
 * they can pick up a domain's `_templates/*.eta` overrides. `root` is the
 * domain folder `filePath` was found in; Markdown wikilinks resolve within it.
 */
export async function serveFile(
  filePath: string,
  config: EffectiveConfig,
  request: ServeRequest = {},
  roots: string[] = [],
  root?: string,
): Promise<Response> {
  const ext = effectiveExtension(filePath, config);

  switch (ext) {
    case ".md":
      return renderMarkdown(filePath, config, request, roots, root);
    case ".opml":
      return renderOpml(filePath, config, request, roots);
    case ".base":
      if (root !== undefined) return renderBase(filePath, config, request, roots, root);
      return serveStatic(filePath, config, ext);
    default:
      return serveStatic(filePath, config, ext);
  }
}

/**
 * How long browsers may cache a non-HTML static asset (in seconds). One hour is
 * long enough to spare repeat requests for CSS/favicons/images yet short enough
 * that edits show up soon after.
 */
const STATIC_MAX_AGE_SECONDS = 3600;

/** Serve a file's raw bytes with a Content-Type derived from `ext`. */
async function serveStatic(
  filePath: string,
  config: EffectiveConfig,
  ext: string,
): Promise<Response> {
  const data = await readFile(filePath);
  const contentType = contentTypeForExtension(ext, config.defaultType);
  // Copy into a fresh ArrayBuffer-backed view so the Response body is a clean
  // Uint8Array regardless of Node Buffer pooling.
  const body = new Uint8Array(data);
  const headers: Record<string, string> = { "content-type": contentType };
  // Cache non-HTML assets (CSS, favicons, images, JS): they're externalized so
  // browsers can reuse them across page loads. HTML stays uncached so in-place
  // edits to pages are served fresh.
  if (!contentType.startsWith("text/html")) {
    headers["cache-control"] = `public, max-age=${STATIC_MAX_AGE_SECONDS}`;
    headers["last-modified"] = statSync(filePath).mtime.toUTCString();
  }
  return new Response(body, {
    status: 200,
    headers,
  });
}
