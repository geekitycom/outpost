/**
 * Credential checking for HTTP Basic auth. Deliberately free of Hono and admin
 * code so other authenticated surfaces (e.g. a future WebDAV endpoint) can
 * reuse it: callers hand in the raw `Authorization` header and a policy.
 */

import {
  createHash,
  randomBytes,
  scrypt,
  timingSafeEqual,
  type ScryptOptions,
} from "node:crypto";

/**
 * Async scrypt: it runs on the libuv thread pool, so a burst of login attempts
 * cannot block the event loop that serves every domain.
 */
function scryptAsync(
  password: string,
  salt: Buffer,
  keylen: number,
  options: ScryptOptions,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keylen, options, (err, key) =>
      err ? reject(err) : resolve(key),
    );
  });
}

/** A stored credential: an scrypt hash string, or a plaintext password. */
export type Credential =
  | { kind: "hash"; hash: string }
  | { kind: "plain"; password: string };

/** Who may log in: one username and its credential. */
export interface BasicAuthPolicy {
  username: string;
  credential: Credential;
}

/** Shortest password the admin page and the hash CLI accept. */
export const MIN_PASSWORD_LENGTH = 8;

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LENGTH = 32;
const SALT_LENGTH = 16;

/**
 * Hash `password` with scrypt and a random salt, as
 * `scrypt$N$r$p$<saltB64>$<hashB64>`.
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_LENGTH);
  const hash = await scryptAsync(password, salt, KEY_LENGTH, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return [
    "scrypt",
    SCRYPT_N,
    SCRYPT_R,
    SCRYPT_P,
    salt.toString("base64"),
    hash.toString("base64"),
  ].join("$");
}

/**
 * Check `password` against `credential` in constant time. A malformed hash
 * string, or scrypt parameters Node refuses, verify as `false`.
 */
export async function verifyPassword(
  password: string,
  credential: Credential,
): Promise<boolean> {
  if (credential.kind === "plain") {
    return digestsEqual(password, credential.password);
  }

  const parts = credential.hash.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, n, r, p, saltB64, hashB64] = parts;
  const N = parsePositiveInt(n);
  const R = parsePositiveInt(r);
  const P = parsePositiveInt(p);
  if (N === undefined || R === undefined || P === undefined) return false;
  if (!isBase64(saltB64) || !isBase64(hashB64)) return false;
  const expected = Buffer.from(hashB64, "base64");
  if (expected.length === 0) return false;

  try {
    const actual = await scryptAsync(
      password,
      Buffer.from(saltB64, "base64"),
      expected.length,
      { N, r: R, p: P },
    );
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/**
 * Check an HTTP `Authorization` header against `policy`. Accepts only
 * `Basic <base64(user:pass)>`; the decoded value splits on its first colon, so
 * a password may itself contain colons.
 */
export async function checkBasicAuth(
  authorization: string | undefined,
  policy: BasicAuthPolicy,
): Promise<boolean> {
  if (authorization === undefined) return false;
  const match = /^Basic\s+(\S+)\s*$/i.exec(authorization);
  const encoded = match?.[1];
  if (encoded === undefined || !isBase64(encoded)) return false;

  const decoded = Buffer.from(encoded, "base64").toString("utf8");
  const colon = decoded.indexOf(":");
  if (colon === -1) return false;
  const username = decoded.slice(0, colon);
  const password = decoded.slice(colon + 1);

  // Evaluate both checks so a wrong username costs the same as a wrong password.
  const userOk = digestsEqual(username, policy.username);
  const passOk = await verifyPassword(password, policy.credential);
  return userOk && passOk;
}

/** Compare two strings in constant time via equal-length SHA-256 digests. */
function digestsEqual(a: string, b: string): boolean {
  const da = createHash("sha256").update(a, "utf8").digest();
  const db = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(da, db);
}

function parsePositiveInt(value: string | undefined): number | undefined {
  if (value === undefined || !/^[1-9]\d*$/.test(value)) return undefined;
  return Number.parseInt(value, 10);
}

function isBase64(value: string | undefined): value is string {
  return (
    value !== undefined &&
    value.length > 0 &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(value)
  );
}
