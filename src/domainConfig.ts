import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { basename, dirname, join } from "node:path";
import type { BasicAuthPolicy, Credential } from "./auth.js";
import type { Config } from "./config.js";
import type { Visibility } from "./frontMatter.js";

/**
 * Per-domain overrides read from an optional `config.json` at the root of a
 * domain folder (§4). Every field is optional; unknown keys in the file are
 * ignored (whitelist approach). This type is deliberately distinct from the
 * global env `Config` so the two stay composable via {@link effectiveConfig}.
 */
export interface DomainConfig {
  /** Base name (no extension) of a directory's index file. */
  indexFilename?: string;
  /** Content-Type for extension-less files. */
  defaultType?: string;
  /** Treat an extension-less file as if it had this extension (e.g. "md"). */
  defaultExtension?: string;
  /** Fallback page title for the Markdown/OPML wrappers when the document has none. */
  siteTitle?: string;
  /** List a directory that has no index file instead of returning 404. */
  directoryListing?: boolean;
  /** Whether a Markdown note without its own say is public or private. */
  defaultVisibility?: Visibility;
  /** Turn wikilinks into standard Markdown links in raw Markdown responses. */
  convertObsidianMarkdown?: boolean;
  /** The optional admin page, merged down the cascade field by field. */
  admin?: AdminConfig;
  /** The optional WebDAV endpoint, merged down the cascade field by field. */
  webdav?: WebdavConfig;
}

/**
 * The raw `admin` block of one or more merged `config.json` files. Every field
 * is optional; {@link resolveAdmin} decides whether the result is usable.
 */
export interface AdminConfig {
  /** Only a real `true` enables the page. */
  enabled?: boolean;
  /** URL path of the admin page; defaults to `/admin`. */
  path?: string;
  username?: string;
  /**
   * From `passwordHash` or, failing that, plaintext `password` in the same
   * file. One field, so a more specific root replaces the credential whole.
   */
  credential?: Credential;
}

/** A usable admin page: enabled, with a valid path and complete credentials. */
export interface AdminSettings {
  path: string;
  auth: BasicAuthPolicy;
}

/**
 * The raw `webdav` block of one or more merged `config.json` files. WebDAV has
 * no credentials of its own: {@link resolveWebdav} borrows the admin block's.
 */
export interface WebdavConfig {
  /** Only a real `true` enables the endpoint. */
  enabled?: boolean;
  /** URL path the endpoint is mounted at; defaults to `/webdav`. */
  path?: string;
  /** Refuse every method that changes files. */
  readOnly?: boolean;
}

/** A usable WebDAV endpoint: enabled, with a valid path and admin credentials. */
export interface WebdavSettings {
  path: string;
  readOnly: boolean;
  auth: BasicAuthPolicy;
}

/** The `config.json` keys the admin page edits. */
export const CONTENT_KEYS = [
  "indexFilename",
  "defaultType",
  "defaultExtension",
  "siteTitle",
] as const;
export type ContentKey = (typeof CONTENT_KEYS)[number];

/**
 * The global {@link Config} overlaid with a request's per-domain overrides.
 * It IS a `Config` (so it threads through `resolve`/`serve` unchanged) plus the
 * domain-only fields the resolver, renderers, and dispatch consult.
 */
export interface EffectiveConfig extends Config {
  defaultExtension?: string;
  siteTitle?: string;
  directoryListing?: boolean;
  defaultVisibility?: Visibility;
  convertObsidianMarkdown?: boolean;
}

/** The domain config file name; never served to clients (§3.2). */
const CONFIG_FILENAME = "config.json";

/**
 * Read and validate a domain folder's optional `config.json` (§4).
 *
 * Safe by construction: only known keys are read (unknown keys ignored), and a
 * missing / malformed / wrong-typed file never throws — it degrades to `{}` so
 * defaults apply. No redirects, no remote fetching, no code eval. Read per
 * request (files are tiny); a cache can be added later behind this seam.
 */
export function loadDomainConfig(domainFolder: string): DomainConfig {
  let raw: string;
  try {
    raw = readFileSync(join(domainFolder, CONFIG_FILENAME), "utf8");
  } catch {
    // No config.json (or unreadable) — defaults apply. Not worth a warning.
    return {};
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    console.warn(
      `Outpost: ignoring malformed config.json in ${domainFolder} (invalid JSON)`,
    );
    return {};
  }

  if (!isPlainObject(parsed)) {
    console.warn(
      `Outpost: ignoring config.json in ${domainFolder} (not a JSON object)`,
    );
    return {};
  }

  const obj = parsed;
  const config: DomainConfig = {};

  const indexFilename = readString(obj.indexFilename);
  if (indexFilename !== undefined) config.indexFilename = indexFilename;

  const defaultType = readString(obj.defaultType);
  if (defaultType !== undefined) config.defaultType = defaultType;

  const defaultExtension = readString(obj.defaultExtension);
  if (defaultExtension !== undefined) {
    // Store without a leading dot; the dispatcher re-attaches one.
    config.defaultExtension = defaultExtension.replace(/^\.+/, "").toLowerCase();
  }

  const siteTitle = readString(obj.siteTitle);
  if (siteTitle !== undefined) config.siteTitle = siteTitle;

  if (typeof obj.directoryListing === "boolean") {
    config.directoryListing = obj.directoryListing;
  }

  if (obj.defaultVisibility === "public" || obj.defaultVisibility === "private") {
    config.defaultVisibility = obj.defaultVisibility;
  }

  if (typeof obj.convertObsidianMarkdown === "boolean") {
    config.convertObsidianMarkdown = obj.convertObsidianMarkdown;
  }

  const admin = readAdmin(obj.admin);
  if (admin !== undefined) config.admin = admin;

  const webdav = readWebdav(obj.webdav);
  if (webdav !== undefined) config.webdav = webdav;

  return config;
}

/** Read the keys present in a raw `admin` block; wrong types are ignored. */
function readAdmin(value: unknown): AdminConfig | undefined {
  if (!isPlainObject(value)) return undefined;
  const admin: AdminConfig = {};
  if (typeof value.enabled === "boolean") admin.enabled = value.enabled;
  const path = readString(value.path);
  if (path !== undefined) admin.path = path;
  const username = readString(value.username);
  if (username !== undefined) admin.username = username;
  const hash = readString(value.passwordHash);
  const password = readString(value.password);
  if (hash !== undefined) admin.credential = { kind: "hash", hash };
  else if (password !== undefined) admin.credential = { kind: "plain", password };
  return admin;
}

/** Read the keys present in a raw `webdav` block; wrong types are ignored. */
function readWebdav(value: unknown): WebdavConfig | undefined {
  if (!isPlainObject(value)) return undefined;
  const webdav: WebdavConfig = {};
  if (typeof value.enabled === "boolean") webdav.enabled = value.enabled;
  const path = readString(value.path);
  if (path !== undefined) webdav.path = path;
  if (typeof value.readOnly === "boolean") webdav.readOnly = value.readOnly;
  return webdav;
}

/**
 * Merge a cascade of domain roots into a single {@link DomainConfig} (§4).
 *
 * `roots` is ordered most-specific-first (index 0 is the exact domain folder;
 * later entries are fallbacks such as the default / example-default roots).
 * Each root's `config.json` is read via {@link loadDomainConfig} — which yields
 * only the keys actually present — then merged so the most-specific root wins
 * per key. We walk from the last (least-specific) root forward, `Object.assign`-
 * ing onto an accumulator, so earlier roots overwrite later ones and a root
 * whose file is missing/malformed (an empty config) contributes nothing.
 */
export function loadDomainConfigCascade(roots: string[]): DomainConfig {
  const merged: DomainConfig = {};
  for (let i = roots.length - 1; i >= 0; i--) {
    const root = roots[i];
    if (root === undefined) continue;
    const { admin, webdav, ...rest } = loadDomainConfig(root);
    Object.assign(merged, rest);
    // The blocks merge field by field, so a host can override only its password.
    if (admin !== undefined) merged.admin = { ...merged.admin, ...admin };
    if (webdav !== undefined) merged.webdav = { ...merged.webdav, ...webdav };
  }
  return merged;
}

/**
 * Turn a merged `admin` block into usable settings, or `undefined` when the
 * page is off: not explicitly enabled, missing a username or credential, or
 * configured with an unsafe path. The path defaults to `/admin` and loses any
 * trailing slash.
 */
export function resolveAdmin(
  admin: AdminConfig | undefined,
): AdminSettings | undefined {
  if (admin?.enabled !== true) return undefined;
  const auth = resolveAuth(admin);
  if (auth === undefined) return undefined;
  const raw = admin.path ?? "/admin";
  const path = parseMountPath(raw);
  if (path === undefined) {
    warnOnce(`Outpost: admin page disabled, invalid admin.path ${JSON.stringify(raw)}`);
    return undefined;
  }
  return { path, auth };
}

/**
 * Turn a merged `webdav` block into usable settings, or `undefined` when the
 * endpoint is off: not explicitly enabled, the `admin` block lacks a username
 * or credential, the path is unsafe, or the path holds the admin page. The
 * admin page itself need not be enabled. The path defaults to `/webdav`.
 */
export function resolveWebdav(
  webdav: WebdavConfig | undefined,
  admin: AdminConfig | undefined,
): WebdavSettings | undefined {
  if (webdav?.enabled !== true || admin === undefined) return undefined;
  const auth = resolveAuth(admin);
  if (auth === undefined) return undefined;
  const raw = webdav.path ?? "/webdav";
  const path = parseMountPath(raw);
  if (path === undefined) {
    warnOnce(`Outpost: WebDAV disabled, invalid webdav.path ${JSON.stringify(raw)}`);
    return undefined;
  }
  const adminPath = resolveAdmin(admin)?.path;
  if (adminPath !== undefined && isUnderPath(adminPath, path)) {
    warnOnce(`Outpost: WebDAV disabled, webdav.path ${path} holds the admin page ${adminPath}`);
    return undefined;
  }
  return { path, readOnly: webdav.readOnly === true, auth };
}

/**
 * Validate a configured mount path (`admin.path`, `webdav.path`) and drop any
 * trailing slash. `undefined` when it does not start with `/`, is `/` itself,
 * or contains `..`, `//`, or a backslash.
 */
export function parseMountPath(raw: string): string | undefined {
  const path = raw.replace(/\/+$/, "");
  if (
    !raw.startsWith("/") ||
    path === "" ||
    path.includes("..") ||
    path.includes("//") ||
    path.includes("\\")
  ) {
    return undefined;
  }
  return path;
}

/** True when `pathname` is `mount` itself or lies beneath it. */
export function isUnderPath(pathname: string, mount: string): boolean {
  return pathname === mount || pathname.startsWith(`${mount}/`);
}

/** The admin block's login, or `undefined` when it lacks one. */
function resolveAuth(admin: AdminConfig): BasicAuthPolicy | undefined {
  const { username, credential } = admin;
  if (username === undefined || credential === undefined) return undefined;
  if (credential.kind === "plain") {
    warnOnce(
      `Outpost: admin user ${JSON.stringify(username)} has a plaintext password; ` +
        "replace it with passwordHash (see hash-password)",
    );
  }
  return { username, credential };
}

/**
 * Write the admin page's edits into `<domainFolder>/config.json`, creating the
 * folder and file if needed. Every other key in the file, the rest of `admin`
 * included, is preserved. An empty value deletes its key so it inherits again.
 * `passwordHash` sets `admin.passwordHash` and removes any plaintext
 * `admin.password`. `webdav` holds the host's own WebDAV keys: each one it
 * lacks is removed from the file's `webdav` block (other keys in the block
 * stay), and a block left empty is removed. `directoryListing`,
 * `defaultVisibility`, and `convertObsidianMarkdown`, when given, set their keys; left
 * out, a key is untouched.
 *
 * Throws, writing nothing, when the existing file is unreadable, invalid JSON,
 * or not an object. The write is atomic: a temp file in the same folder, then
 * a rename.
 */
export function writeDomainSettings(
  domainFolder: string,
  values: Record<ContentKey, string>,
  {
    passwordHash,
    webdav,
    directoryListing,
    defaultVisibility,
    convertObsidianMarkdown,
  }: {
    passwordHash?: string;
    webdav?: WebdavConfig;
    directoryListing?: boolean;
    defaultVisibility?: Visibility;
    convertObsidianMarkdown?: boolean;
  } = {},
): void {
  const file = join(domainFolder, CONFIG_FILENAME);
  mkdirSync(domainFolder, { recursive: true });

  const existing = readRawConfig(file);
  const obj = existing?.obj ?? {};
  for (const key of CONTENT_KEYS) {
    if (values[key] === "") delete obj[key];
    else obj[key] = values[key];
  }
  if (directoryListing !== undefined) obj.directoryListing = directoryListing;
  if (defaultVisibility !== undefined) obj.defaultVisibility = defaultVisibility;
  if (convertObsidianMarkdown !== undefined) obj.convertObsidianMarkdown = convertObsidianMarkdown;
  if (passwordHash !== undefined) {
    const admin = isPlainObject(obj.admin) ? obj.admin : {};
    admin.passwordHash = passwordHash;
    delete admin.password;
    obj.admin = admin;
  }
  if (webdav !== undefined) {
    const block = isPlainObject(obj.webdav) ? obj.webdav : {};
    for (const key of ["enabled", "path", "readOnly"] as const) {
      if (webdav[key] === undefined) delete block[key];
      else block[key] = webdav[key];
    }
    if (Object.keys(block).length === 0) delete obj.webdav;
    else obj.webdav = block;
  }

  const tmp = tempPathFor(file);
  try {
    writeFileSync(tmp, `${JSON.stringify(obj, null, 2)}\n`, {
      mode: existing?.mode ?? 0o644,
    });
    renameSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

/**
 * A fresh sibling of `file` to write before renaming it into place:
 * `.<name>.<12 hex>.tmp`. WebDAV hides every name that {@link isTempName}
 * matches, so clients never see a half-written file.
 */
export function tempPathFor(file: string): string {
  return join(dirname(file), `.${basename(file)}.${randomBytes(6).toString("hex")}.tmp`);
}

/** True for a name {@link tempPathFor} makes. */
export function isTempName(name: string): boolean {
  return /^\..+\.[0-9a-f]{12}\.tmp$/.test(name);
}

/** Read `file` as a JSON object; `undefined` if absent, throws if malformed. */
function readRawConfig(
  file: string,
): { obj: Record<string, unknown>; mode: number } | undefined {
  let raw: string;
  let mode: number;
  try {
    raw = readFileSync(file, "utf8");
    mode = statSync(file).mode & 0o777;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`${file} is not valid JSON; fix it by hand first`);
  }
  if (!isPlainObject(parsed)) {
    throw new Error(`${file} is not a JSON object; fix it by hand first`);
  }
  return { obj: parsed, mode };
}

/**
 * Merge per-domain overrides onto the global config for a single request.
 * Returns a fresh object (never mutates the global config). Domain values win
 * where present; otherwise the global defaults stand.
 */
export function effectiveConfig(
  config: Config,
  domain: DomainConfig,
): EffectiveConfig {
  const eff: EffectiveConfig = {
    ...config,
    indexFilename: domain.indexFilename ?? config.indexFilename,
    defaultType: domain.defaultType ?? config.defaultType,
  };
  if (domain.defaultExtension !== undefined) {
    eff.defaultExtension = domain.defaultExtension;
  }
  if (domain.siteTitle !== undefined) {
    eff.siteTitle = domain.siteTitle;
  }
  if (domain.directoryListing !== undefined) {
    eff.directoryListing = domain.directoryListing;
  }
  if (domain.defaultVisibility !== undefined) {
    eff.defaultVisibility = domain.defaultVisibility;
  }
  if (domain.convertObsidianMarkdown !== undefined) {
    eff.convertObsidianMarkdown = domain.convertObsidianMarkdown;
  }
  return eff;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const warned = new Set<string>();
/** Config is read per request; log each distinct problem once per process. */
function warnOnce(message: string): void {
  if (warned.has(message)) return;
  warned.add(message);
  console.warn(message);
}

/** Accept only non-empty strings; anything else (wrong type) is ignored. */
function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}
