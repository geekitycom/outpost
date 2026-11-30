/**
 * A small WebDAV (RFC 4918) server over one domain's exact host folder.
 *
 * Every request needs the admin block's Basic-auth login. Each method is one
 * entry in {@link METHODS}; the dispatcher handles auth, read-only mode, and
 * path mapping once, so handlers only see a safe {@link Resource}. Locks are
 * advisory: LOCK hands out a token and nothing enforces it, which is enough
 * for macOS Finder and Windows Explorer to mount the folder read-write.
 */

import {
  cpSync,
  createReadStream,
  createWriteStream,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  type Stats,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import type { Context } from "hono";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { checkBasicAuth } from "./auth.js";
import {
  isTempName,
  isUnderPath,
  tempPathFor,
  type WebdavSettings,
} from "./domainConfig.js";
import { normalizeHost } from "./domains.js";
import { contentTypeFor } from "./mime.js";
import { escapeHtml as escapeXml } from "./render/templates.js";

/** What the WebDAV handler needs about the current request's domain. */
export interface WebdavContext {
  host: string;
  /** The exact host folder; WebDAV never reaches the cascade fallbacks. */
  root: string;
  webdav: WebdavSettings;
}

/** A request path mapped to a file under the host folder. */
interface Resource {
  /** Decoded path segments below the mount; empty for the mount itself. */
  segments: string[];
  file: string;
}

type Mapping =
  | { kind: "ok"; resource: Resource }
  | { kind: "invalid" }
  | { kind: "hidden" };

interface DavRequest {
  c: Context;
  ctx: WebdavContext;
  target: Resource;
}

interface Method {
  /** Changes files: refused in read-only mode, and 403 (not 404) on hidden paths. */
  writes: boolean;
  handle(req: DavRequest): Response | Promise<Response>;
}

const METHODS: Record<string, Method> = {
  OPTIONS: { writes: false, handle: options },
  PROPFIND: { writes: false, handle: propfind },
  GET: { writes: false, handle: get },
  HEAD: { writes: false, handle: get },
  PUT: { writes: true, handle: put },
  DELETE: { writes: true, handle: remove },
  MKCOL: { writes: true, handle: mkcol },
  COPY: { writes: true, handle: (req) => transfer(req, "copy") },
  MOVE: { writes: true, handle: (req) => transfer(req, "move") },
  PROPPATCH: { writes: true, handle: proppatch },
  LOCK: { writes: true, handle: lock },
  UNLOCK: { writes: true, handle: () => status(204) },
};

/** The domain config file, hidden at the root of the host folder. */
const CONFIG_FILENAME = "config.json";

const XML_TYPE = "application/xml; charset=utf-8";

/** Lock timeout handed to clients; they refresh before it runs out. */
const LOCK_TIMEOUT = "Second-3600";

/** Filesystem errors a client caused, and the status that tells it so. */
const ERRNO_STATUS: Record<string, number> = {
  ENOENT: 404,
  ENOTDIR: 409,
  EEXIST: 405,
  EACCES: 403,
  EPERM: 403,
  ENOSPC: 507,
};

/** Serve one WebDAV request. Every response is `Cache-Control: no-store`. */
export async function handleWebdav(
  c: Context,
  ctx: WebdavContext,
): Promise<Response> {
  const res = await dispatch(c, ctx);
  res.headers.set("Cache-Control", "no-store");
  return res;
}

async function dispatch(c: Context, ctx: WebdavContext): Promise<Response> {
  if (!(await checkBasicAuth(c.req.header("authorization"), ctx.webdav.auth))) {
    return status(401, {
      "WWW-Authenticate": 'Basic realm="Outpost WebDAV", charset="UTF-8"',
    });
  }

  const name = c.req.method;
  const method = Object.hasOwn(METHODS, name) ? METHODS[name] : undefined;
  if (method === undefined) {
    return status(405, { Allow: allowedMethods(ctx.webdav.readOnly) });
  }
  if (method.writes && ctx.webdav.readOnly) return status(403);

  const mapping = mapPath(
    ctx.root,
    new URL(c.req.url).pathname.slice(ctx.webdav.path.length),
  );
  if (mapping.kind === "invalid") return status(400);
  if (mapping.kind === "hidden") return status(method.writes ? 403 : 404);
  const target = mapping.resource;

  if (method.writes) mkdirSync(ctx.root, { recursive: true });
  if (!staysInside(ctx.root, target.file)) {
    return status(method.writes ? 403 : 404);
  }

  try {
    return await method.handle({ c, ctx, target });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    const mapped = code === undefined ? undefined : ERRNO_STATUS[code];
    if (mapped !== undefined) return status(mapped);
    console.error(`Outpost: WebDAV ${name} failed for ${ctx.host}: ${String(err)}`);
    return status(500);
  }
}

/**
 * Map the part of a URL path below the mount to a file under `root`. Each
 * segment is percent-decoded on its own, so an encoded slash cannot add a
 * separator. A segment that is `.`, `..`, or holds a slash, backslash, or NUL
 * is invalid. Names {@link isHiddenName} matches are hidden.
 */
function mapPath(root: string, remainder: string): Mapping {
  const segments: string[] = [];
  for (const raw of remainder.split("/")) {
    if (raw === "") continue;
    let segment: string;
    try {
      segment = decodeURIComponent(raw);
    } catch {
      return { kind: "invalid" };
    }
    if (segment === "." || segment === ".." || /[/\\\0]/.test(segment)) {
      return { kind: "invalid" };
    }
    segments.push(segment);
  }
  if (segments.some((segment, i) => isHiddenName(segment, i === 0))) {
    return { kind: "hidden" };
  }
  return { kind: "ok", resource: { segments, file: join(root, ...segments) } };
}

/**
 * The root `config.json` holds the password hash (matched case-insensitively,
 * for case-insensitive filesystems). Temp files are half-written PUTs and
 * admin-page saves. Other dot-files, such as `.obsidian/`, are ordinary files
 * here; the public site never serves them anyway.
 */
function isHiddenName(name: string, atRoot: boolean): boolean {
  return isTempName(name) || (atRoot && name.toLowerCase() === CONFIG_FILENAME);
}

/**
 * True when `file`, or the nearest ancestor of it that exists, resolves
 * (through symlinks) to the root folder or somewhere beneath it.
 */
function staysInside(root: string, file: string): boolean {
  let rootReal: string;
  try {
    rootReal = realpathSync(root);
  } catch {
    return true; // No root yet, so nothing on disk to escape through.
  }
  for (let current = file; ; current = dirname(current)) {
    try {
      const real = realpathSync(current);
      return real === rootReal || real.startsWith(rootReal + sep);
    } catch {
      if (dirname(current) === current) return false;
    }
  }
}

function options({ ctx }: DavRequest): Response {
  return status(200, {
    DAV: ctx.webdav.readOnly ? "1" : "1, 2",
    Allow: allowedMethods(ctx.webdav.readOnly),
    "MS-Author-Via": "DAV",
  });
}

function allowedMethods(readOnly: boolean): string {
  return Object.entries(METHODS)
    .filter(([, method]) => !readOnly || !method.writes)
    .map(([name]) => name)
    .join(", ");
}

/**
 * List a resource's properties. Every request gets the same live properties,
 * whatever its body asks for. `Depth: infinity`, or no Depth, walks the whole
 * tree: a syncing client that got less would take the missing files as
 * deleted. Symlinks that leave the host folder are skipped, and a folder
 * reached a second time (a symlink loop) is listed but not entered again.
 */
function propfind({ c, ctx, target }: DavRequest): Response {
  const depthHeader = c.req.header("depth")?.toLowerCase() ?? "infinity";
  const depth =
    depthHeader === "infinity" ? Infinity : depthHeader === "0" ? 0 : depthHeader === "1" ? 1 : NaN;
  if (Number.isNaN(depth)) return status(400);

  const stats = statOrNull(target.file);
  // A host folder that does not exist yet is an empty collection.
  if (stats === null && target.segments.length > 0) return status(404);

  const responses = [describe(ctx, target.segments, stats)];
  const visited = new Set<string>();
  const walk = (dir: string, segments: string[], remaining: number): void => {
    const real = realpathSync(dir);
    if (visited.has(real)) return;
    visited.add(real);
    for (const name of readdirSync(dir).sort()) {
      if (isHiddenName(name, segments.length === 0)) continue;
      const file = join(dir, name);
      if (!staysInside(ctx.root, file)) continue;
      const childStats = statOrNull(file);
      if (childStats === null) continue;
      const childSegments = [...segments, name];
      responses.push(describe(ctx, childSegments, childStats));
      if (childStats.isDirectory() && remaining > 1) walk(file, childSegments, remaining - 1);
    }
  };
  if (depth > 0 && (stats?.isDirectory() ?? false)) walk(target.file, target.segments, depth);
  return multistatus(responses);
}

/** One `<D:response>` with the live properties of a file or collection. */
function describe(
  ctx: WebdavContext,
  segments: string[],
  stats: Stats | null,
): string {
  const collection = stats === null || stats.isDirectory();
  const props = [
    `<D:displayname>${escapeXml(segments.at(-1) ?? ctx.host)}</D:displayname>`,
    collection ? "<D:resourcetype><D:collection/></D:resourcetype>" : "<D:resourcetype/>",
  ];
  if (stats !== null) {
    props.push(
      `<D:getlastmodified>${stats.mtime.toUTCString()}</D:getlastmodified>`,
      `<D:creationdate>${stats.birthtime.toISOString()}</D:creationdate>`,
    );
    if (!collection) {
      props.push(
        `<D:getcontentlength>${stats.size}</D:getcontentlength>`,
        `<D:getcontenttype>${escapeXml(contentType(segments))}</D:getcontenttype>`,
        `<D:getetag>${escapeXml(etag(stats))}</D:getetag>`,
      );
    }
  }
  if (!ctx.webdav.readOnly) {
    props.push(
      "<D:supportedlock><D:lockentry><D:lockscope><D:exclusive/></D:lockscope>" +
        "<D:locktype><D:write/></D:locktype></D:lockentry></D:supportedlock>",
    );
  }
  return propstat(href(ctx, segments, collection), props.join(""));
}

/**
 * Raw bytes; a collection answers with a short note instead of a listing.
 * GET honours one byte range (see {@link parseRange}); HEAD ignores Range, as
 * RFC 9110 defines ranges for GET only.
 */
function get({ c, target }: DavRequest): Response {
  const stats = statOrNull(target.file);
  if (stats === null) return status(404);
  if (stats.isDirectory()) {
    return new Response("This is a WebDAV folder. Open it with a WebDAV client.\n", {
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }
  const tag = etag(stats);
  const lastModified = stats.mtime.toUTCString();
  const headers: Record<string, string> = {
    "Content-Type": contentType(target.segments),
    "Accept-Ranges": "bytes",
    "Last-Modified": lastModified,
    ETag: tag,
  };
  if (c.req.method === "HEAD") {
    return new Response(null, { headers: { ...headers, "Content-Length": String(stats.size) } });
  }

  const ifRange = c.req.header("if-range");
  const fresh = ifRange === undefined || ifRange === tag || ifRange === lastModified;
  const range = fresh ? parseRange(c.req.header("range"), stats.size) : "full";
  if (range === "unsatisfiable") {
    return status(416, { ...headers, "Content-Range": `bytes */${stats.size}` });
  }
  const stream = (slice?: { start: number; end: number }): ReadableStream =>
    Readable.toWeb(createReadStream(target.file, slice)) as ReadableStream;
  if (range === "full") {
    headers["Content-Length"] = String(stats.size);
    return new Response(stream(), { headers });
  }
  headers["Content-Length"] = String(range.end - range.start + 1);
  headers["Content-Range"] = `bytes ${range.start}-${range.end}/${stats.size}`;
  return new Response(stream(range), { status: 206, headers });
}

/**
 * Read a `Range` header against a file of `size` bytes. One range
 * (`bytes=a-b`, `bytes=a-`, or the suffix `bytes=-n`) gives inclusive offsets;
 * one that starts past the end is unsatisfiable. A missing, malformed, or
 * multi-range header gets the whole file.
 */
function parseRange(
  header: string | undefined,
  size: number,
): { start: number; end: number } | "unsatisfiable" | "full" {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? "");
  if (match === null) return "full";
  const [first, last] = [match[1] ?? "", match[2] ?? ""];
  if (first === "" && last === "") return "full";
  if (first === "") {
    const suffix = Number(last);
    return suffix === 0 || size === 0
      ? "unsatisfiable"
      : { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(first);
  const end = last === "" ? Infinity : Number(last);
  if (end < start) return "full";
  if (start >= size) return "unsatisfiable";
  return { start, end: Math.min(end, size - 1) };
}

/**
 * Write the body to a hidden temp file beside the target, then rename it into
 * place. The response carries the new file's ETag, so a client need not stat.
 */
async function put({ c, target }: DavRequest): Promise<Response> {
  const existing = statOrNull(target.file);
  if (target.segments.length === 0 || existing?.isDirectory()) return status(405);
  if (!isDirectory(dirname(target.file))) return status(409);

  const tmp = tempPathFor(target.file);
  const body = c.req.raw.body;
  try {
    await pipeline(
      body === null ? Readable.from([]) : Readable.fromWeb(body as NodeReadableStream),
      createWriteStream(tmp),
    );
    renameSync(tmp, target.file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
  return status(existing === null ? 201 : 204, { ETag: etag(statSync(target.file)) });
}

/** Delete a file, or a collection and everything in it. */
function remove({ target }: DavRequest): Response {
  if (target.segments.length === 0) return status(403);
  if (lstatOrNull(target.file) === null) return status(404);
  rmSync(target.file, { recursive: true });
  return status(204);
}

async function mkcol({ c, target }: DavRequest): Promise<Response> {
  if ((await c.req.arrayBuffer()).byteLength > 0) return status(415);
  if (lstatOrNull(target.file) !== null) return status(405);
  if (!isDirectory(dirname(target.file))) return status(409);
  mkdirSync(target.file);
  return status(201);
}

/**
 * COPY or MOVE to the `Destination` header, which must name this host and a
 * path under the same mount. `Overwrite: F` refuses an existing destination;
 * COPY with `Depth: 0` copies a collection without its members.
 */
function transfer({ c, ctx, target }: DavRequest, kind: "copy" | "move"): Response {
  const dest = destination(c, ctx);
  if (dest instanceof Response) return dest;

  const overwrite = c.req.header("overwrite")?.toUpperCase() ?? "T";
  const depth = c.req.header("depth") ?? "infinity";
  if (overwrite !== "T" && overwrite !== "F") return status(400);
  if (kind === "copy" && depth !== "0" && depth.toLowerCase() !== "infinity") {
    return status(400);
  }

  const source = lstatOrNull(target.file);
  if (source === null) return status(404);
  // Neither end may contain the other, which also rules out the root.
  if (startsWith(dest.segments, target.segments) || startsWith(target.segments, dest.segments)) {
    return status(403);
  }
  const replaced = lstatOrNull(dest.file) !== null;
  if (replaced && overwrite === "F") return status(412);
  if (!isDirectory(dirname(dest.file))) return status(409);

  if (replaced) rmSync(dest.file, { recursive: true });
  if (kind === "move") renameSync(target.file, dest.file);
  else if (source.isDirectory() && depth === "0") mkdirSync(dest.file);
  else cpSync(target.file, dest.file, { recursive: true, verbatimSymlinks: true });
  return status(replaced ? 204 : 201);
}

/** Parse and map the `Destination` header, or the error response it earns. */
function destination(c: Context, ctx: WebdavContext): Resource | Response {
  const header = c.req.header("destination");
  if (header === undefined) return status(400);
  let url: URL;
  try {
    // A bare path means this host.
    url = new URL(header, `http://${ctx.host}`);
  } catch {
    return status(400);
  }
  if (normalizeHost(url.host) !== ctx.host) return status(502);
  if (!isUnderPath(url.pathname, ctx.webdav.path)) return status(403);
  const mapping = mapPath(ctx.root, url.pathname.slice(ctx.webdav.path.length));
  if (mapping.kind === "invalid") return status(400);
  if (mapping.kind === "hidden") return status(403);
  if (!staysInside(ctx.root, mapping.resource.file)) return status(403);
  return mapping.resource;
}

/**
 * Accept every property change and store none. Finder and Windows set
 * properties after a copy (Finder's own metadata, Windows file times) and
 * treat a refusal as a failed copy.
 */
async function proppatch({ c, ctx, target }: DavRequest): Promise<Response> {
  if (lstatOrNull(target.file) === null) return status(404);
  const root = parseXml(await c.req.text());
  if (root === undefined) return status(400);

  const props = root.children
    .filter((op) => op.ns === "DAV:" && (op.name === "set" || op.name === "remove"))
    .flatMap((op) => op.children.filter((el) => el.ns === "DAV:" && el.name === "prop"))
    .flatMap((prop) => prop.children)
    .map((el) => `<x:${el.name} xmlns:x="${escapeXml(el.ns)}"/>`);
  const collection = isDirectory(target.file);
  return multistatus([propstat(href(ctx, target.segments, collection), props.join(""))]);
}

/**
 * Grant an exclusive write lock that nothing enforces. A refresh (an `If`
 * header naming a token) gets its token back; LOCK on a missing file creates
 * it empty, as RFC 4918 requires.
 */
function lock({ c, ctx, target }: DavRequest): Response {
  let created = false;
  if (lstatOrNull(target.file) === null) {
    if (!isDirectory(dirname(target.file))) return status(409);
    writeFileSync(target.file, "", { flag: "wx" });
    created = true;
  }
  const refreshed = /<((?:urn:uuid|opaquelocktoken):[^>]+)>/.exec(c.req.header("if") ?? "")?.[1];
  const token = refreshed ?? `urn:uuid:${randomUUID()}`;
  const depth = c.req.header("depth") === "0" ? "0" : "infinity";
  const lockRoot = href(ctx, target.segments, isDirectory(target.file));
  const body =
    `<?xml version="1.0" encoding="utf-8"?>\n` +
    `<D:prop xmlns:D="DAV:"><D:lockdiscovery><D:activelock>` +
    `<D:locktype><D:write/></D:locktype><D:lockscope><D:exclusive/></D:lockscope>` +
    `<D:depth>${depth}</D:depth><D:timeout>${LOCK_TIMEOUT}</D:timeout>` +
    `<D:locktoken><D:href>${escapeXml(token)}</D:href></D:locktoken>` +
    `<D:lockroot><D:href>${lockRoot}</D:href></D:lockroot>` +
    `</D:activelock></D:lockdiscovery></D:prop>\n`;
  return new Response(body, {
    status: created ? 201 : 200,
    headers: { "Content-Type": XML_TYPE, "Lock-Token": `<${token}>` },
  });
}

/** A parsed XML element with its namespace resolved. */
interface XmlElement {
  ns: string;
  name: string;
  children: XmlElement[];
}

type OrderedNode = Record<string, unknown> & { ":@"?: Record<string, string> };

const xmlParser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: "",
  processEntities: false,
});

/** Parse a request body into its root element, or `undefined` if malformed. */
function parseXml(text: string): XmlElement | undefined {
  if (XMLValidator.validate(text) !== true) return undefined;
  const nodes = xmlParser.parse(text) as OrderedNode[];
  return toElements(nodes, {})[0];
}

function toElements(
  nodes: OrderedNode[],
  scope: Record<string, string>,
): XmlElement[] {
  const elements: XmlElement[] = [];
  for (const node of nodes) {
    const tag = Object.keys(node).find((key) => key !== ":@");
    if (tag === undefined || tag === "#text" || tag.startsWith("?")) continue;
    const inner = { ...scope };
    for (const [attr, value] of Object.entries(node[":@"] ?? {})) {
      if (attr === "xmlns") inner[""] = value;
      else if (attr.startsWith("xmlns:")) inner[attr.slice(6)] = value;
    }
    const colon = tag.indexOf(":");
    const prefix = colon === -1 ? "" : tag.slice(0, colon);
    elements.push({
      ns: inner[prefix] ?? "",
      name: tag.slice(colon + 1),
      children: toElements(node[tag] as OrderedNode[], inner),
    });
  }
  return elements;
}

function multistatus(responses: string[]): Response {
  const body =
    `<?xml version="1.0" encoding="utf-8"?>\n` +
    `<D:multistatus xmlns:D="DAV:">${responses.join("")}</D:multistatus>\n`;
  return new Response(body, { status: 207, headers: { "Content-Type": XML_TYPE } });
}

function propstat(hrefXml: string, props: string): string {
  return (
    `<D:response><D:href>${hrefXml}</D:href><D:propstat><D:prop>${props}</D:prop>` +
    `<D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`
  );
}

/** The escaped URL path of a resource; collections end in a slash. */
function href(ctx: WebdavContext, segments: string[], collection: boolean): string {
  const path = segments.map(encodeURIComponent).join("/");
  const tail = collection && path !== "" ? "/" : "";
  return escapeXml(`${ctx.webdav.path}/${path}${tail}`);
}

function contentType(segments: string[]): string {
  return contentTypeFor(segments.at(-1) ?? "", "application/octet-stream");
}

/**
 * Inode, size, and mtime in microseconds. A PUT renames a new inode into
 * place, so every PUT changes the tag even within one clock tick; an in-place
 * edit changes it whenever the mtime moves by a microsecond.
 */
function etag(stats: Stats): string {
  const micros = Math.round(stats.mtimeMs * 1000);
  return `"${[stats.ino, stats.size, micros].map((n) => n.toString(16)).join("-")}"`;
}

/** True when `path` is `prefix` or lies beneath it. */
function startsWith(path: string[], prefix: string[]): boolean {
  return prefix.every((segment, i) => path[i] === segment);
}

function status(code: number, headers?: Record<string, string>): Response {
  return new Response(null, { status: code, headers });
}

function statOrNull(file: string): Stats | null {
  try {
    return statSync(file);
  } catch {
    return null;
  }
}

function lstatOrNull(file: string): Stats | null {
  try {
    return lstatSync(file);
  } catch {
    return null;
  }
}

function isDirectory(file: string): boolean {
  return statOrNull(file)?.isDirectory() ?? false;
}
