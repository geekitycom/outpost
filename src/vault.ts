import { readdirSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { isInside, isServableName } from "./resolve.js";

/**
 * How long a domain folder's file list is reused. Short enough that a note
 * synced in a moment ago resolves on the next page view, long enough that a
 * burst of page views walks the folder once.
 */
const TTL_MS = 2000;

const cache = new Map<string, { expires: number; files: readonly string[] }>();

/**
 * Every file the site would serve under the domain folder `root`, as
 * root-relative POSIX paths. Applies the resolver's rules: hidden (`.`/`_`)
 * names and `config.json` are skipped, and a symlink counts only when its real
 * path stays inside `root`. Cached per root for {@link TTL_MS}.
 */
export function vaultFiles(root: string): readonly string[] {
  const now = Date.now();
  const hit = cache.get(root);
  if (hit && hit.expires > now) return hit.files;
  const files: string[] = [];
  walk(root, root, "", files, new Set());
  cache.set(root, { expires: now + TTL_MS, files });
  return files;
}

function walk(
  root: string,
  dir: string,
  prefix: string,
  out: string[],
  seen: Set<string>,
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
    if (isDir) walk(root, full, `${rel}/`, out, seen);
    else if (isFile) out.push(rel);
  }
}
