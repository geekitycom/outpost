import { describe, it, expect } from "vitest";
import {
  checkBasicAuth,
  hashPassword,
  verifyPassword,
  type BasicAuthPolicy,
} from "../src/auth.js";

const basic = (userPass: string): string =>
  `Basic ${Buffer.from(userPass, "utf8").toString("base64")}`;

describe("hashPassword / verifyPassword", () => {
  it("round-trips: the hash verifies its own password and rejects others", async () => {
    const hash = await hashPassword("correct horse");
    expect(hash).toMatch(/^scrypt\$16384\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
    expect(await verifyPassword("correct horse", { kind: "hash", hash })).toBe(true);
    expect(await verifyPassword("wrong horse", { kind: "hash", hash })).toBe(false);
  });

  it("salts each hash, so the same password hashes differently", async () => {
    expect(await hashPassword("same")).not.toBe(await hashPassword("same"));
  });

  it.each([
    "",
    "not-a-hash",
    "bcrypt$16384$8$1$c2FsdA==$aGFzaA==",
    "scrypt$abc$8$1$c2FsdA==$aGFzaA==",
    "scrypt$16384$8$1$c2FsdA==",
    "scrypt$16384$8$1$!!!$aGFzaA==",
    "scrypt$16384$8$1$c2FsdA==$",
    "scrypt$3$8$1$c2FsdA==$aGFzaA==", // N not a power of two: scrypt throws
  ])("treats malformed hash %j as a failed check", async (hash) => {
    expect(await verifyPassword("anything", { kind: "hash", hash })).toBe(false);
  });

  it("compares plaintext credentials exactly", async () => {
    expect(await verifyPassword("secret", { kind: "plain", password: "secret" })).toBe(true);
    expect(await verifyPassword("Secret", { kind: "plain", password: "secret" })).toBe(false);
  });
});

describe("checkBasicAuth", () => {
  const policy: BasicAuthPolicy = {
    username: "andrew",
    credential: { kind: "plain", password: "pa:ss:word" },
  };

  it("accepts the right user and a password containing colons", async () => {
    expect(await checkBasicAuth(basic("andrew:pa:ss:word"), policy)).toBe(true);
  });

  it("accepts a lowercase scheme name", async () => {
    expect(await checkBasicAuth(basic("andrew:pa:ss:word").replace("Basic", "basic"), policy)).toBe(true);
  });

  it("works against a hashed credential", async () => {
    const hashed: BasicAuthPolicy = {
      username: "andrew",
      credential: { kind: "hash", hash: await hashPassword("hunter22") },
    };
    expect(await checkBasicAuth(basic("andrew:hunter22"), hashed)).toBe(true);
    expect(await checkBasicAuth(basic("andrew:hunter23"), hashed)).toBe(false);
  });

  it("decodes UTF-8 credentials", async () => {
    const utf8: BasicAuthPolicy = {
      username: "zoë",
      credential: { kind: "plain", password: "pässwörd" },
    };
    expect(await checkBasicAuth(basic("zoë:pässwörd"), utf8)).toBe(true);
  });

  it.each([
    ["missing header", undefined],
    ["wrong user", basic("someone:pa:ss:word")],
    ["wrong password", basic("andrew:nope")],
    ["no colon", basic("andrewpa")],
    ["wrong scheme", `Bearer ${Buffer.from("andrew:pa:ss:word").toString("base64")}`],
    ["bad base64", "Basic !!!not-base64!!!"],
    ["empty credentials", "Basic "],
  ])("rejects %s", async (_label, header) => {
    expect(await checkBasicAuth(header, policy)).toBe(false);
  });
});

describe("event loop", () => {
  it("does not block other work while verifying a hash", async () => {
    const hash = await hashPassword("correct horse");
    let ticks = 0;
    const timer = setInterval(() => ticks++, 0);
    await Promise.all(
      Array.from({ length: 8 }, () =>
        verifyPassword("wrong horse", { kind: "hash", hash }),
      ),
    );
    clearInterval(timer);
    expect(ticks).toBeGreaterThan(0);
  });
});
