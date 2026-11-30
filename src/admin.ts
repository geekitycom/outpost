import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Context } from "hono";
import { checkBasicAuth, hashPassword, MIN_PASSWORD_LENGTH } from "./auth.js";
import type { Config } from "./config.js";
import { normalizeHost } from "./domains.js";
import {
  CONTENT_KEYS,
  loadDomainConfig,
  loadDomainConfigCascade,
  writeDomainSettings,
  type AdminSettings,
  type ContentKey,
} from "./domainConfig.js";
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

type FormResult =
  | { ok: true; values: Values; password: string | undefined }
  | { ok: false; values: Values; error: string };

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
    const saved = new URL(c.req.url).searchParams.get("saved") === "1";
    return renderForm(c, ctx, 200, saved ? { notice: "Settings saved." } : {});
  }
  if (method !== "POST") {
    c.header("Allow", "GET, HEAD, POST");
    return c.text("Method Not Allowed", 405);
  }
  if (!isSameOrigin(c, ctx.host)) {
    return c.text("Forbidden: cross-origin request", 403);
  }

  let body: Record<string, unknown>;
  try {
    body = await c.req.parseBody();
  } catch {
    body = {};
  }
  const form = parseForm(body);
  if (!form.ok) {
    return renderForm(c, ctx, 400, { error: form.error, values: form.values });
  }

  try {
    writeDomainSettings(
      hostFolder(ctx),
      form.values,
      form.password === undefined ? undefined : await hashPassword(form.password),
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`Outpost: admin save failed for ${ctx.host}: ${message}`);
    return renderForm(c, ctx, 500, {
      error: `Could not save: ${message}`,
      values: form.values,
    });
  }
  return c.redirect(`${ctx.admin.path}?saved=1`, 303);
}

/** The folder the page writes: always the exact host, never a fallback root. */
function hostFolder(ctx: AdminContext): string {
  return join(ctx.config.domainsDir, ctx.host);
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

  const fail = (error: string): FormResult => ({ ok: false, values, error });
  if (missing.length > 0) return fail(`Missing form fields: ${missing.join(", ")}.`);
  for (const key of CONTENT_KEYS) {
    if (hasControlChars(values[key])) {
      return fail(`${FIELDS[key].label} contains control characters.`);
    }
  }
  if (values.defaultExtension !== "" && !/^[a-z0-9]+$/.test(values.defaultExtension)) {
    return fail("Default extension may contain only letters and digits.");
  }

  const password = typeof body.newPassword === "string" ? body.newPassword : "";
  const confirm = typeof body.confirmPassword === "string" ? body.confirmPassword : "";
  if (password === "" && confirm === "") {
    return { ok: true, values, password: undefined };
  }
  if (password !== confirm) return fail("The new passwords do not match.");
  if (password.length < MIN_PASSWORD_LENGTH) {
    return fail(`The new password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
  }
  return { ok: true, values, password };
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
  status: 200 | 400 | 500,
  state: { notice?: string; error?: string; values?: Values },
): Response {
  const folder = hostFolder(ctx);
  const own = loadDomainConfig(folder);
  const inherited = loadDomainConfigCascade(
    ctx.roots.filter((root) => root !== folder),
  );
  const fallback: Partial<Values> = {
    indexFilename: ctx.config.indexFilename,
    defaultType: ctx.config.defaultType,
  };

  const filePath = join(folder, "config.json");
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
  };
  const source = loadTemplateSource(ctx.roots, "admin") ?? ADMIN_FALLBACK;
  return c.html(renderTemplate(source, data, ctx.roots), status);
}
