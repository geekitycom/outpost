import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Context } from "hono";
import { checkBasicAuth, hashPassword, MIN_PASSWORD_LENGTH } from "./auth.js";
import type { Config } from "./config.js";
import { hostFolder, normalizeHost, requestOrigin } from "./domains.js";
import {
  CONTENT_KEYS,
  isUnderPath,
  loadDomainConfig,
  loadDomainConfigCascade,
  parseMountPath,
  resolveWebdav,
  writeDomainSettings,
  type AdminSettings,
  type ContentKey,
  type DomainConfig,
  type WebdavConfig,
} from "./domainConfig.js";
import {
  FAVICON_FILES,
  generateFavicons,
  MAX_FAVICON_BYTES,
  presentFavicons,
  removeFavicons,
  writeFavicons,
} from "./favicon.js";
import type { Visibility } from "./frontMatter.js";
import {
  ADMIN_FALLBACK,
  loadTemplateSource,
  renderTemplate,
} from "./render/templates.js";

/** What the admin handler needs about the current request's domain. */
export interface AdminContext {
  host: string;
  roots: string[];
  admin: AdminSettings;
  config: Config;
}

const FIELDS: Record<ContentKey, { label: string; help: string }> = {
  siteTitle: {
    label: "Site title",
    help: "Page title for Markdown and OPML pages that have none of their own.",
  },
  indexFilename: {
    label: "Index filename",
    help: "Base name, without extension, of a directory's index file.",
  },
  defaultType: {
    label: "Default type",
    help: "Content-Type for files without an extension.",
  },
  defaultExtension: {
    label: "Default extension",
    help: "Treat files without an extension as this type, for example md or opml.",
  },
};

type Values = Record<ContentKey, string>;

type Status = 200 | 400 | 413 | 500;

/** Room for the multipart framing and the other fields around an upload. */
const MAX_BODY_BYTES = MAX_FAVICON_BYTES + 64 * 1024;
const TOO_LARGE = `The image is larger than ${MAX_FAVICON_BYTES / 1024 / 1024} MB.`;

/** Success messages after a POST/redirect/GET, by the `done` query value. */
const NOTICES = new Map([
  ["saved", "Settings saved."],
  ["icons", "Icons updated."],
  ["icons-reset", "Icons reset to the defaults."],
]);

/** The submitted WebDAV section; `path` is empty to inherit. */
interface WebdavForm {
  enabled: boolean;
  path: string;
  readOnly: boolean;
}

/**
 * `webdav`, `directoryListing`, `defaultVisibility`, and `convertObsidianMarkdown`
 * are undefined when the form lacks that field (an older template).
 */
interface Submitted {
  values: Values;
  webdav: WebdavForm | undefined;
  directoryListing: boolean | undefined;
  defaultVisibility: Visibility | undefined;
  convertObsidianMarkdown: boolean | undefined;
}
type FormResult =
  | (Submitted & { ok: true; password: string | undefined })
  | (Submitted & { ok: false; error: string });

/** The host folder's own config and what the rest of the cascade supplies. */
interface Layers {
  folder: string;
  own: DomainConfig;
  inherited: DomainConfig;
}

/**
 * Serve the admin page for one domain: Basic auth on every request, the
 * settings form on GET, and a same-origin-only save on POST that writes the
 * exact host folder's `config.json`.
 */
export async function handleAdmin(
  c: Context,
  ctx: AdminContext,
): Promise<Response> {
  c.header("Cache-Control", "no-store");

  if (!(await checkBasicAuth(c.req.header("authorization"), ctx.admin.auth))) {
    c.header("WWW-Authenticate", 'Basic realm="Outpost admin", charset="UTF-8"');
    return c.text("Authentication required", 401);
  }

  const method = c.req.method;
  if (method === "GET" || method === "HEAD") {
    const done = new URL(c.req.url).searchParams.get("done");
    return renderForm(c, ctx, 200, { notice: NOTICES.get(done ?? "") });
  }
  if (method !== "POST") {
    c.header("Allow", "GET, HEAD, POST");
    return c.text("Method Not Allowed", 405);
  }
  if (!isSameOrigin(c, ctx.host)) {
    return c.text("Forbidden: cross-origin request", 403);
  }

  const body = await readBody(c.req.raw);
  if (body === "too-large") return renderForm(c, ctx, 413, { error: TOO_LARGE });
  if (body.action === "favicon") return saveFavicons(c, ctx, body.image);
  if (body.action === "favicon-reset") return resetFavicons(c, ctx, body.confirmReset === "on");

  const form = parseForm(body);
  if (!form.ok) return renderForm(c, ctx, 400, form);

  const layers = loadLayers(ctx);
  if (form.webdav && holdsAdminPage(form.webdav, layers, ctx.admin.path)) {
    return renderForm(c, ctx, 400, {
      ...form,
      error: `The WebDAV path must not contain the admin page (${ctx.admin.path}).`,
    });
  }

  try {
    writeDomainSettings(layers.folder, form.values, {
      passwordHash:
        form.password === undefined ? undefined : await hashPassword(form.password),
      webdav: form.webdav && webdavToWrite(form.webdav, layers),
      directoryListing: checkboxToWrite("directoryListing", form.directoryListing, layers),
      convertObsidianMarkdown: checkboxToWrite("convertObsidianMarkdown", form.convertObsidianMarkdown, layers),
      defaultVisibility: defaultVisibilityToWrite(form.defaultVisibility, layers),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`Outpost: admin save failed for ${ctx.host}: ${message}`);
    return renderForm(c, ctx, 500, { ...form, error: `Could not save: ${message}` });
  }
  return c.redirect(`${ctx.admin.path}?done=saved`, 303);
}

/**
 * Read a form body of at most {@link MAX_BODY_BYTES}, stopping as soon as it
 * passes the limit. The last value of a repeated field wins. A body that is
 * not a form reads as no fields.
 */
async function readBody(req: Request): Promise<Record<string, string | File> | "too-large"> {
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return "too-large";
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (req.body) {
    for await (const chunk of req.body) {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) return "too-large";
      chunks.push(chunk);
    }
  }
  try {
    const parsed = await new Response(Buffer.concat(chunks), {
      headers: { "content-type": req.headers.get("content-type") ?? "" },
    }).formData();
    return Object.fromEntries(parsed);
  } catch {
    return {};
  }
}

/** Generate the icon set from the uploaded image and write it to the host folder. */
async function saveFavicons(
  c: Context,
  ctx: AdminContext,
  image: string | File | undefined,
): Promise<Response> {
  if (!(image instanceof File) || image.size === 0) {
    return renderForm(c, ctx, 400, { error: "Choose an image to upload." });
  }
  if (image.size > MAX_FAVICON_BYTES) return renderForm(c, ctx, 413, { error: TOO_LARGE });

  const name = loadDomainConfigCascade(ctx.roots).siteTitle ?? ctx.host;
  const result = await generateFavicons(new Uint8Array(await image.arrayBuffer()), name);
  if (!result.ok) return renderForm(c, ctx, 400, { error: result.error });
  try {
    writeFavicons(hostFolder(ctx.host, ctx.config), result.files);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`Outpost: favicon save failed for ${ctx.host}: ${message}`);
    return renderForm(c, ctx, 500, { error: `Could not save the icons: ${message}` });
  }
  return c.redirect(`${ctx.admin.path}?done=icons`, 303);
}

/** Delete the host's own icon files so the cascade's defaults show again. */
function resetFavicons(c: Context, ctx: AdminContext, confirmed: boolean): Response {
  if (!confirmed) {
    return renderForm(c, ctx, 400, { error: "Tick the box to confirm the reset." });
  }
  try {
    removeFavicons(hostFolder(ctx.host, ctx.config));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`Outpost: favicon reset failed for ${ctx.host}: ${message}`);
    return renderForm(c, ctx, 500, { error: `Could not reset the icons: ${message}` });
  }
  return c.redirect(`${ctx.admin.path}?done=icons-reset`, 303);
}

function loadLayers(ctx: AdminContext): Layers {
  const folder = hostFolder(ctx.host, ctx.config);
  return {
    folder,
    own: loadDomainConfig(folder),
    inherited: loadDomainConfigCascade(ctx.roots.filter((root) => root !== folder)),
  };
}

/**
 * The host's own `webdav` keys after a save. A checkbox that matches what the
 * host inherits writes nothing unless the host already sets that key, so an
 * unrelated save does not pin inherited values into the host's file.
 */
function webdavToWrite(form: WebdavForm, { own, inherited }: Layers): WebdavConfig {
  const keep = (key: "enabled" | "readOnly"): boolean | undefined =>
    own.webdav?.[key] === undefined && form[key] === (inherited.webdav?.[key] ?? false)
      ? undefined
      : form[key];
  return {
    enabled: keep("enabled"),
    path: form.path === "" ? undefined : form.path,
    readOnly: keep("readOnly"),
  };
}

/** A top-level checkbox's key after a save, by the same rule as {@link webdavToWrite}. */
function checkboxToWrite(
  key: "directoryListing" | "convertObsidianMarkdown",
  checked: boolean | undefined,
  { own, inherited }: Layers,
): boolean | undefined {
  return own[key] === undefined && checked === (inherited[key] ?? false) ? undefined : checked;
}

/** The host's `defaultVisibility` after a save, by the same rule as {@link webdavToWrite}. */
function defaultVisibilityToWrite(
  selected: Visibility | undefined,
  { own, inherited }: Layers,
): Visibility | undefined {
  return own.defaultVisibility === undefined &&
    selected === (inherited.defaultVisibility ?? "public")
    ? undefined
    : selected;
}

/** True when the submitted settings would turn WebDAV on over the admin page. */
function holdsAdminPage(form: WebdavForm, { inherited }: Layers, adminPath: string): boolean {
  const path = parseMountPath(form.path || (inherited.webdav?.path ?? "/webdav"));
  return form.enabled && path !== undefined && isUnderPath(adminPath, path);
}

/**
 * CSRF guard: the `Origin` header must name this host. Without one, accept
 * only a browser's `Sec-Fetch-Site: same-origin`.
 */
function isSameOrigin(c: Context, host: string): boolean {
  const origin = c.req.header("origin");
  if (origin !== undefined) {
    try {
      return normalizeHost(new URL(origin).host) === host;
    } catch {
      return false;
    }
  }
  return c.req.header("sec-fetch-site") === "same-origin";
}

/** Validate the submitted form. Every content field must be present. */
function parseForm(body: Record<string, unknown>): FormResult {
  const values = {} as Values;
  const missing: string[] = [];
  for (const key of CONTENT_KEYS) {
    const raw = body[key];
    if (typeof raw !== "string") missing.push(key);
    values[key] = typeof raw === "string" ? raw.trim() : "";
  }
  values.defaultExtension = values.defaultExtension
    .replace(/^\.+/, "")
    .toLowerCase();
  // Unchecked checkboxes are absent from the body, so the path field marks
  // whether the template has a WebDAV section at all.
  const webdav: WebdavForm | undefined =
    typeof body.webdavPath === "string"
      ? {
          enabled: body.webdavEnabled === "on",
          path: body.webdavPath.trim(),
          readOnly: body.webdavReadOnly === "on",
        }
      : undefined;
  // A hidden "off" precedes the checkbox, and the last value wins, so the
  // field is absent only when the template has no such checkbox.
  const checkbox = (name: string) =>
    typeof body[name] === "string" ? body[name] === "on" : undefined;
  const directoryListing = checkbox("directoryListing");
  const convertObsidianMarkdown = checkbox("convertObsidianMarkdown");
  const visibility = body.defaultVisibility;
  const defaultVisibility =
    visibility === "public" || visibility === "private" ? visibility : undefined;

  const fail = (error: string): FormResult => ({
    ok: false,
    values,
    webdav,
    directoryListing,
    defaultVisibility,
    convertObsidianMarkdown,
    error,
  });
  if (missing.length > 0) return fail(`Missing form fields: ${missing.join(", ")}.`);
  if (visibility !== undefined && defaultVisibility === undefined) {
    return fail("Default visibility must be public or private.");
  }
  for (const key of CONTENT_KEYS) {
    if (hasControlChars(values[key])) {
      return fail(`${FIELDS[key].label} contains control characters.`);
    }
  }
  if (values.defaultExtension !== "" && !/^[a-z0-9]+$/.test(values.defaultExtension)) {
    return fail("Default extension may contain only letters and digits.");
  }
  if (
    webdav !== undefined &&
    webdav.path !== "" &&
    (hasControlChars(webdav.path) || parseMountPath(webdav.path) === undefined)
  ) {
    return fail("The WebDAV path must start with / and must not be / or contain .., //, or \\.");
  }

  const password = typeof body.newPassword === "string" ? body.newPassword : "";
  const confirm = typeof body.confirmPassword === "string" ? body.confirmPassword : "";
  if (password === "" && confirm === "") {
    return {
      ok: true,
      values,
      webdav,
      directoryListing,
      defaultVisibility,
      convertObsidianMarkdown,
      password: undefined,
    };
  }
  if (password !== confirm) return fail("The new passwords do not match.");
  if (password.length < MIN_PASSWORD_LENGTH) {
    return fail(`The new password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
  }
  return {
    ok: true,
    values,
    webdav,
    directoryListing,
    defaultVisibility,
    convertObsidianMarkdown,
    password,
  };
}

function hasControlChars(value: string): boolean {
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * Render the settings form. Each input holds the host file's own value (or the
 * rejected submission); its placeholder shows what the rest of the cascade, or
 * the global default, supplies when the field is empty.
 */
function renderForm(
  c: Context,
  ctx: AdminContext,
  status: Status,
  state: { notice?: string; error?: string } & Partial<Submitted>,
): Response {
  const { folder, own, inherited } = loadLayers(ctx);
  const merged = loadDomainConfigCascade(ctx.roots);
  const live = resolveWebdav(merged.webdav, merged.admin);
  const origin = requestOrigin(
    new URL(c.req.url),
    (name) => c.req.header(name),
    ctx.config.trustForwardedHeaders,
  );
  const fallback: Partial<Values> = {
    indexFilename: ctx.config.indexFilename,
    defaultType: ctx.config.defaultType,
  };

  const filePath = join(folder, "config.json");
  const icons = presentFavicons(folder);
  const data = {
    host: ctx.host,
    action: ctx.admin.path,
    filePath,
    fileExists: existsSync(filePath),
    minPasswordLength: MIN_PASSWORD_LENGTH,
    notice: state.notice,
    error: state.error,
    fields: CONTENT_KEYS.map((key) => ({
      key,
      ...FIELDS[key],
      value: state.values?.[key] ?? own[key] ?? "",
      placeholder: inherited[key] ?? fallback[key] ?? "",
    })),
    directoryListing: state.directoryListing ?? merged.directoryListing === true,
    defaultVisibility: state.defaultVisibility ?? merged.defaultVisibility ?? "public",
    convertObsidianMarkdown: state.convertObsidianMarkdown ?? merged.convertObsidianMarkdown === true,
    webdav: {
      enabled: state.webdav?.enabled ?? merged.webdav?.enabled === true,
      path: state.webdav?.path ?? own.webdav?.path ?? "",
      placeholder: inherited.webdav?.path ?? "/webdav",
      readOnly: state.webdav?.readOnly ?? merged.webdav?.readOnly === true,
      url: live && `${origin}${live.path}/`,
    },
    icons: {
      folder,
      files: FAVICON_FILES,
      custom: icons.length > 0,
      // Changes whenever the host's icons change, so the preview skips the cache.
      version: Math.max(
        0,
        ...icons.map((name) => statSync(join(folder, name), { throwIfNoEntry: false })?.mtimeMs ?? 0),
      ),
    },
  };
  const source = loadTemplateSource(ctx.roots, "admin") ?? ADMIN_FALLBACK;
  return c.html(renderTemplate(source, data, ctx.roots), status);
}
