import { readFileSync } from "node:fs";
import { Hono } from "hono";
import type { Context } from "hono";
import type { Config } from "./config.js";
import { normalizeHost, domainSearchRoots, hostFolder, requestOrigin } from "./domains.js";
import { handleAdmin } from "./admin.js";
import {
  effectiveConfig,
  isUnderPath,
  loadDomainConfigCascade,
  resolveAdmin,
  resolveWebdav,
} from "./domainConfig.js";
import { handleWebdav } from "./webdav.js";
import { resolveInRoots } from "./resolve.js";
import { serveFile } from "./serve.js";
import { renderDirectory } from "./render/directory.js";
import {
  loadTemplateSource,
  NOT_FOUND_FALLBACK,
  renderTemplate,
} from "./render/templates.js";

/**
 * The running version, read from `package.json` at startup rather than
 * hardcoded — release-please bumps only `package.json`, so a literal here would
 * silently drift after every release. `package.json` sits one level up from both
 * `src/` (dev) and `dist/` (the compiled runtime), and ships in the Docker image.
 */
export const VERSION = (
  JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as { version: string }
).version;

/**
 * Build the Hono app: operational endpoints first, then a catch-all that routes
 * by the requested host to a domain folder and serves/redirects/404s (§3).
 */
export function createApp(config: Config): Hono {
  const app = new Hono();

  // Health check for Docker / Caddy. Matched before any host routing.
  app.get("/healthz", (c) => c.text("ok"));
  app.get("/version", (c) => c.text(VERSION));

  app.all("*", async (c) => {
    const url = new URL(c.req.url);
    const pathname = url.pathname;

    // Determine the host (§3.1): Host header, then optional X-Forwarded-Host.
    let host = normalizeHost(c.req.header("host"));
    if (host === undefined && config.trustForwardedHeaders) {
      host = normalizeHost(c.req.header("x-forwarded-host"));
    }

    if (host === undefined) {
      // Never let a missing/undefined host crash the server — serve 404. There
      // is no host, so there are no cascade roots: the emergency fallback applies.
      log(c.req.method, "-", pathname, 404);
      return notFound(c, [], pathname);
    }

    // The ordered cascade of domain roots this request walks (§3.1): exact host
    // → wildcard → default → the shipped example default.
    const roots = domainSearchRoots(host, config);
    // Per-domain config.json overrides for this request (§4), merged down the
    // cascade (most-specific root wins). Read per request; missing/malformed
    // files degrade to global defaults.
    const merged = loadDomainConfigCascade(roots);

    // An enabled WebDAV endpoint owns its path and everything beneath it.
    const webdav = resolveWebdav(merged.webdav, merged.admin);
    if (webdav && isUnderPath(pathname, webdav.path)) {
      const root = hostFolder(host, config);
      const res = await handleWebdav(c, { host, root, webdav });
      log(c.req.method, host, pathname, res.status);
      return res;
    }

    // An enabled admin page shadows any file at its exact path (with or
    // without a trailing slash); deeper paths fall through to normal serving.
    const admin = resolveAdmin(merged.admin);
    if (admin && (pathname === admin.path || pathname === `${admin.path}/`)) {
      const res = await handleAdmin(c, { host, roots, admin, config });
      log(c.req.method, host, pathname, res.status);
      return res;
    }

    const eff = effectiveConfig(config, merged);
    // First root with a non-404 result wins (file, redirect, or short-circuit).
    const result = resolveInRoots(roots, pathname, eff);
    // The request slice renderers need for content negotiation (§3.3: raw
    // Markdown or OPML via the Accept header or ?format=) and absolute URLs.
    const request = {
      accept: c.req.header("accept"),
      format: url.searchParams.get("format") ?? undefined,
      origin: requestOrigin(url, (name) => c.req.header(name), config.trustForwardedHeaders),
      path: pathname,
    };

    switch (result.kind) {
      case "redirect": {
        const location = result.location + url.search;
        log(c.req.method, host, pathname, 301);
        return c.redirect(location, 301);
      }
      case "file": {
        // The cascade roots let `.md`/`.opml` pick up `_templates/*.eta` overrides.
        const res = await serveFile(result.path, eff, request, roots, result.root);
        // A folder URL answered by its index names the file it served.
        if (result.location !== undefined) {
          res.headers.set("content-location", result.location);
        }
        log(c.req.method, host, pathname, res.status);
        return res;
      }
      case "directory": {
        const res = renderDirectory(
          result.dir,
          result.root,
          result.segments,
          roots,
          eff,
          request,
        );
        log(c.req.method, host, pathname, res.status);
        return res;
      }
      case "notFound":
      default: {
        log(c.req.method, host, pathname, 404);
        return notFound(c, roots, pathname);
      }
    }
  });

  return app;
}

/**
 * Render the 404 page via the template cascade: the source of the first
 * `_templates/404.eta` found across `roots`, or the embedded
 * {@link NOT_FOUND_FALLBACK} when none supply one (or when there are no roots,
 * e.g. the no-host early path). `path` names the missing resource in the page.
 */
function notFound(c: Context, roots: string[], path: string): Response {
  const source = loadTemplateSource(roots, "404") ?? NOT_FOUND_FALLBACK;
  return c.html(renderTemplate(source, { path }, roots), 404);
}

/** Basic stdout request logging: method, host, path, status. */
function log(method: string, host: string, path: string, status: number): void {
  console.log(`${method} ${host} ${path} ${status}`);
}
