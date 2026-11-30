import { readdirSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import type { EffectiveConfig } from "./domainConfig.js";
import { isInside, isServableName } from "./resolve.js";
import { servedMeta } from "./visibility.js";
import { nameKey } from "./wikilinks.js";

/** A domain folder's servable files, and which notes claim each alias. */
export interface VaultIndex {
  /** Root-relative POSIX paths. */
  files: readonly string[];
  /** Alias, keyed by {@link nameKey}, to the paths of the notes that claim it. */
  aliases: ReadonlyMap<string, readonly string[]>;
}

/**
 * How long a domain folder's file list is reused. Short enough that a note
 * synced in a moment ago resolves on the next page view, long enough that a
 * burst of page views walks the folder once.
 */
const TTL_MS = 2000;

const cache = new Map<string, { expires: number; index: VaultIndex }>();

/**
 * Every file the site would serve under the domain folder `root`, with the
 * aliases its public notes claim. Applies the resolver's rules: hidden
 * (`.`/`_`) names, `config.json`, and private notes are skipped, and a
 * symlink counts only when its real path stays inside `root`. Aliases come
 * from the same cached front matter read that decides visibility. Cached per
 * root and visibility settings for {@link TTL_MS}.
 */
export function vaultIndex(root: string, config: EffectiveConfig): VaultIndex {
  const now = Date.now();
  const key = [root, config.defaultVisibility, config.defaultExtension].join("\0");
  const hit = cache.get(key);
  if (hit && hit.expires > now) return hit.index;
  const index = { files: [] as string[], aliases: new Map<string, string[]>() };
  walk(root, root, "", index, new Set(), config);
  cache.set(key, { expires: now + TTL_MS, index });
  return index;
}

function walk(
  root: string,
  dir: string,
  prefix: string,
  out: { files: string[]; aliases: Map<string, string[]> },
  seen: Set<string>,
  config: EffectiveConfig,
): void {
  let entries;
  try {
    // A symlink back to an ancestor folder would otherwise recurse forever.
    const real = realpathSync(dir);
    if (seen.has(real)) return;
    seen.add(real);
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!isServableName(entry.name)) continue;
    const full = join(dir, entry.name);
    const rel = prefix + entry.name;
    let isDir = entry.isDirectory();
    let isFile = entry.isFile();
    if (entry.isSymbolicLink()) {
      if (!isInside(full, root)) continue;
      try {
        const st = statSync(full);
        isDir = st.isDirectory();
        isFile = st.isFile();
      } catch {
        continue;
      }
    }
    if (isDir) {
      walk(root, full, `${rel}/`, out, seen, config);
      continue;
    }
    const meta = isFile ? servedMeta(full, config) : undefined;
    if (meta === undefined) continue;
    out.files.push(rel);
    for (const alias of meta.aliases) {
      const claims = out.aliases.get(nameKey(alias));
      if (claims === undefined) out.aliases.set(nameKey(alias), [rel]);
      else claims.push(rel);
    }
  }
}
