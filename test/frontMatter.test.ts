import { describe, it, expect } from "vitest";
import {
  FRONT_MATTER_MAX_BYTES,
  noteVisibility,
  splitFrontMatter,
} from "../src/frontMatter.js";

describe("splitFrontMatter", () => {
  it("parses a block and returns the body after it", () => {
    expect(splitFrontMatter("---\ntitle: Hi\ntags: [a, b]\n---\n# Body\n")).toEqual({
      data: { title: "Hi", tags: ["a", "b"] },
      body: "# Body\n",
      malformed: false,
    });
  });

  it("accepts a BOM, CRLF line endings, trailing spaces, and a ... closer", () => {
    expect(splitFrontMatter("﻿--- \r\npublic: true\r\n... \r\nBody\r\n")).toEqual({
      data: { public: true },
      body: "Body\r\n",
      malformed: false,
    });
  });

  it("closes at the end of the file without a newline", () => {
    expect(splitFrontMatter("---\na: 1\n---")).toEqual({ data: { a: 1 }, body: "", malformed: false });
  });

  it("treats an empty block as an empty mapping", () => {
    expect(splitFrontMatter("---\n---\nBody")).toEqual({ data: {}, body: "Body", malformed: false });
  });

  it.each([
    ["no opening line", "# Title\n---\na: 1\n---\n"],
    ["an opening line with text", "--- a\na: 1\n---\n"],
    ["a block that never closes", "---\na: 1\nstill going\n"],
    ["a bare ---", "---"],
  ])("finds no front matter with %s", (_label, source) => {
    expect(splitFrontMatter(source)).toEqual({ data: undefined, body: source, malformed: false });
  });

  it.each([
    ["invalid YAML", "---\na: [1, 2\n---\nBody"],
    ["a list", "---\n- a\n- b\n---\nBody"],
    ["a scalar", "---\njust some text\n---\nBody"],
    ["a duplicate key", "---\na: 1\na: 2\n---\nBody"],
  ])("marks %s as malformed and still strips it", (_label, source) => {
    expect(splitFrontMatter(source)).toEqual({ data: undefined, body: "Body", malformed: true });
  });

  it("ignores a block that closes past the size limit", () => {
    const filler = `x: "${"a".repeat(FRONT_MATTER_MAX_BYTES)}"\n`;
    const source = `---\n${filler}---\nBody`;
    expect(splitFrontMatter(source).data).toBeUndefined();
    expect(splitFrontMatter(source).body).toBe(source);
  });
});

describe("noteVisibility", () => {
  const vis = (data: Record<string, unknown> | undefined, fallback: "public" | "private" = "public") =>
    noteVisibility(data, false, fallback);

  it.each([true, 1, "true", "True", "TRUE", "1"])("public: %j makes a note public", (value) => {
    expect(vis({ public: value }, "private")).toBe("public");
  });

  it.each([false, 0, "false", "False", "0"])("public: %j makes a note private", (value) => {
    expect(vis({ public: value })).toBe("private");
  });

  it.each([true, 1, "TRUE", "1"])("private: %j makes a note private", (value) => {
    expect(vis({ private: value })).toBe("private");
  });

  it.each([false, 0, "false", "0"])("private: %j makes a note public", (value) => {
    expect(vis({ private: value }, "private")).toBe("public");
  });

  it.each([
    ["public: true, private: true", { public: true, private: true }],
    ["public: true, private: \"1\"", { public: true, private: "1" }],
    ["public: false, private: false", { public: false, private: false }],
  ])("private wins a conflict (%s)", (_label, data) => {
    expect(vis(data)).toBe("private");
  });

  it("agrees when both keys say public", () => {
    expect(vis({ public: true, private: false }, "private")).toBe("public");
  });

  it.each([
    ["missing", {}],
    ["no front matter", undefined],
    ["yes", { public: "yes" }],
    ["null", { public: null, private: null }],
    ["a list", { private: [true] }],
    ["2", { private: 2 }],
  ])("falls back to the default when the value is %s", (_label, data) => {
    expect(vis(data, "public")).toBe("public");
    expect(vis(data, "private")).toBe("private");
  });

  it("matches the key names ignoring case", () => {
    expect(vis({ Private: true })).toBe("private");
    expect(vis({ PUBLIC: true }, "private")).toBe("public");
  });

  it("makes malformed front matter private whatever the default", () => {
    expect(noteVisibility(undefined, true, "public")).toBe("private");
  });
});
