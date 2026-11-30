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
  it("round-trips: the hash verifies its own password and rejects others", () => {
    const hash = hashPassword("correct horse");
    expect(hash).toMatch(/^scrypt\$16384\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
    expect(verifyPassword("correct horse", { kind: "hash", hash })).toBe(true);
    expect(verifyPassword("wrong horse", { kind: "hash", hash })).toBe(false);
  });

  it("salts each hash, so the same password hashes differently", () => {
    expect(hashPassword("same")).not.toBe(hashPassword("same"));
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
  ])("treats malformed hash %j as a failed check", (hash) => {
    expect(verifyPassword("anything", { kind: "hash", hash })).toBe(false);
  });

  it("compares plaintext credentials exactly", () => {
    expect(verifyPassword("secret", { kind: "plain", password: "secret" })).toBe(true);
    expect(verifyPassword("Secret", { kind: "plain", password: "secret" })).toBe(false);
  });
});

describe("checkBasicAuth", () => {
  const policy: BasicAuthPolicy = {
    username: "andrew",
    credential: { kind: "plain", password: "pa:ss:word" },
  };

  it("accepts the right user and a password containing colons", () => {
    expect(checkBasicAuth(basic("andrew:pa:ss:word"), policy)).toBe(true);
  });

  it("accepts a lowercase scheme name", () => {
    expect(checkBasicAuth(basic("andrew:pa:ss:word").replace("Basic", "basic"), policy)).toBe(true);
  });

  it("works against a hashed credential", () => {
    const hashed: BasicAuthPolicy = {
      username: "andrew",
      credential: { kind: "hash", hash: hashPassword("hunter22") },
    };
    expect(checkBasicAuth(basic("andrew:hunter22"), hashed)).toBe(true);
    expect(checkBasicAuth(basic("andrew:hunter23"), hashed)).toBe(false);
  });

  it("decodes UTF-8 credentials", () => {
    const utf8: BasicAuthPolicy = {
      username: "zoë",
      credential: { kind: "plain", password: "pässwörd" },
    };
    expect(checkBasicAuth(basic("zoë:pässwörd"), utf8)).toBe(true);
  });

  it.each([
    ["missing header", undefined],
    ["wrong user", basic("someone:pa:ss:word")],
    ["wrong password", basic("andrew:nope")],
    ["no colon", basic("andrewpa")],
    ["wrong scheme", `Bearer ${Buffer.from("andrew:pa:ss:word").toString("base64")}`],
    ["bad base64", "Basic !!!not-base64!!!"],
    ["empty credentials", "Basic "],
  ])("rejects %s", (_label, header) => {
    expect(checkBasicAuth(header, policy)).toBe(false);
  });
});
