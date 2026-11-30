import { describe, it, expect } from "vitest";
import {
  Duration,
  evaluate,
  EvaluationError,
  FileRef,
  Link,
  UnsupportedError,
  formatDate,
  parseDuration,
  type Scope,
  type Value,
} from "../src/bases/evaluate.js";
import { ExpressionSyntaxError, parseExpression } from "../src/bases/expression.js";
import type { Note } from "../src/bases/notes.js";

function note(path: string, properties: Record<string, unknown> = {}, extra: Partial<Note> = {}): Note {
  const name = path.split("/").at(-1)!;
  const dot = name.lastIndexOf(".");
  const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "/";
  return {
    path,
    name,
    basename: name.slice(0, dot),
    folder,
    ext: name.slice(dot + 1),
    size: 100,
    ctime: new Date("2024-01-02T00:00:00Z"),
    mtime: new Date("2024-03-04T05:06:07Z"),
    properties,
    tags: [],
    links: [],
    ...extra,
  };
}

const books = note("Categories/Books.md");
const kelly = note("People/Kevin Kelly.md", { born: "1952-04-27" });
const row = note(
  "Books/Out of Control.md",
  {
    title: "out of control",
    rating: 8,
    price: 12.5,
    year: 1994,
    done: true,
    categories: ["[[Books]]"],
    author: "[[Kevin Kelly]]",
    topics: ["systems", "biology"],
    last: "2024-02-01",
    "with space": "yes",
  },
  { tags: ["book/nonfiction", "reading"], links: ["Books", "Kevin Kelly"] },
);
const base = note("Books/index.base");
const vault = [books, kelly, row, base];

const formulas: Record<string, string> = {
  double: "rating * 2",
  quad: "formula.double * 2",
  loop: "formula.loop + 1",
};

function scope(): Scope {
  const s: Scope = {
    row,
    this: base,
    now: new Date("2025-01-15T12:00:00Z"),
    resolve: (target) => {
      const t = target.toLowerCase().replace(/\.md$/, "");
      return vault.find((n) => n.basename.toLowerCase() === t || n.path.toLowerCase() === t || n.path.toLowerCase() === `${t}.md`);
    },
    formula: (name) => {
      if (name === "loop") throw new EvaluationError("Formula loop refers to itself");
      return evaluate(parseExpression(formulas[name]!), s);
    },
  };
  return s;
}

const run = (source: string): Value => evaluate(parseExpression(source), scope());

describe("operators and precedence", () => {
  it.each<[string, Value]>([
    ["1 + 2 * 3", 7],
    ["(1 + 2) * 3", 9],
    ["10 - 4 - 3", 3],
    ["7 % 4", 3],
    ["-2 * 3", -6],
    ["8 / 2 / 2", 2],
    ["1 < 2 && 2 < 3", true],
    ["1 > 2 || 3 > 2", true],
    ["true || false && false", true],
    ["!(1 == 1)", false],
    ["!false && true", true],
    ["1 == 1 == true", true],
    ["'a' + 'b'", "ab"],
    ["'n' + 1", "n1"],
    ["2 >= 2", true],
    ["2 <= 1", false],
    ['"abc" != "abd"', true],
    ["1 === 1", true],
    ["[1, 2] == [1, 2]", true],
    ["null == null", true],
  ])("%s → %j", (source, expected) => {
    expect(run(source)).toEqual(expected);
  });

  it("short-circuits && and || without evaluating the other side", () => {
    expect(run("false && unknownFunction()")).toBe(false);
    expect(run("true || unknownFunction()")).toBe(true);
  });

  it("compares values of different types as unequal and unordered", () => {
    expect(run("1 == '1'")).toBe(false);
    expect(run("1 < 'a'")).toBe(false);
    expect(run("1 > 'a'")).toBe(false);
  });
});

describe("property access", () => {
  it.each<[string, Value]>([
    ["rating", 8],
    ["note.rating", 8],
    ['note["with space"]', "yes"],
    ["missing", null],
    ["topics[1]", "biology"],
    ["topics[-1]", "biology"],
    ["topics.length", 2],
    ["file.name", "Out of Control.md"],
    ["file.basename", "Out of Control"],
    ["file.path", "Books/Out of Control.md"],
    ["file.folder", "Books"],
    ["file.ext", "md"],
    ["file.size", 100],
    ["file.tags", ["book/nonfiction", "reading"]],
    ["file.properties.rating", 8],
    ["formula.double", 16],
    ["formula.quad", 32],
    ['formula["double"]', 16],
    ["this.file.name", "index.base"],
    ["this.file.folder", "Books"],
  ])("%s → %j", (source, expected) => {
    expect(run(source)).toEqual(expected);
  });

  it("reads file times as dates", () => {
    expect(run("file.mtime")).toEqual(new Date("2024-03-04T05:06:07Z"));
    expect(run("file.ctime.year")).toBe(2024);
  });

  it("turns [[wikilinks]] in front matter into links", () => {
    expect(run("author")).toEqual(new Link("Kevin Kelly"));
    expect(run("categories")).toEqual([new Link("Books")]);
  });

  it("refuses a formula that refers to itself", () => {
    expect(() => run("formula.loop")).toThrow(EvaluationError);
  });

  it("names an unsupported file field", () => {
    expect(() => run("file.backlinks")).toThrow(UnsupportedError);
  });
});

describe("functions", () => {
  it.each<[string, Value]>([
    ['file.inFolder("Books")', true],
    ['file.inFolder("/Books/")', true],
    ['file.inFolder("Boo")', false],
    ['file.inFolder("/")', true],
    ["file.inFolder(this.file.folder)", true],
    ['file.hasTag("book")', true],
    ['file.hasTag("#reading")', true],
    ['file.hasTag("boo")', false],
    ['file.hasTag("x", "reading")', true],
    ['file.hasLink("Books")', true],
    ['file.hasLink(link("Kevin Kelly"))', true],
    ['file.hasLink("Nowhere")', false],
    ['file.hasProperty("rating")', true],
    ['file.hasProperty("nope")', false],
    ['categories.contains(link("Books"))', true],
    ['list(author).contains(link("People/Kevin Kelly"))', true],
    ['topics.containsAny("x", "biology")', true],
    ['topics.containsAll("systems", "biology")', true],
    ['topics.containsAll("systems", "x")', false],
    ['title.contains("control")', true],
    ['title.containsAny("zz", "out")', true],
    ['title.containsAll("out", "of")', true],
    ['title.startsWith("out")', true],
    ['title.endsWith("trol")', true],
    ['title.endsWith("out")', false],
    ['missing.contains("x")', false],
    ["missing.isEmpty()", true],
    ['"".isEmpty()', true],
    ["topics.isEmpty()", false],
    ["[].isEmpty()", true],
    ['if(rating > 5, "good", "bad")', "good"],
    ['if(rating > 9, "good")', null],
    ['number("3.5") + 1', 4.5],
    ["number(true)", 1],
    ["list(rating)", [8]],
    ["list(topics)", ["systems", "biology"]],
    ["list(missing)", []],
    ["title.lower()", "out of control"],
    ["title.title()", "Out Of Control"],
    ["title.length", 14],
    ["(2.3333).round(2)", 2.33],
    ["(3.14159).toFixed(2)", "3.14"],
    ["price.floor()", 12],
    ['topics.join(" / ")', "systems / biology"],
    ["topics.filter(value.startsWith(\"b\"))", ["biology"]],
    ["[1, 2, 3].map(value + index)", [1, 3, 5]],
    ["[1, 2, 3].reduce(acc + value, 0)", 6],
    ["[3, 1, 2].sort()", [1, 2, 3]],
    ["[1, 1, 2].unique()", [1, 2]],
    ["max(1, 5, 3)", 5],
    ["not(false)", true],
    ["empty(missing)", true],
    ['link("Books").asFile().name', "Books.md"],
    ["file.asLink() == this", false],
    ["file == file", true],
  ])("%s → %j", (source, expected) => {
    expect(run(source)).toEqual(expected);
  });

  it("compares a link with this by the file it names", () => {
    const s = { ...scope(), this: kelly };
    expect(evaluate(parseExpression("author == this"), s)).toBe(true);
    expect(evaluate(parseExpression("list(author).contains(this)"), s)).toBe(true);
    expect(evaluate(parseExpression("file.hasLink(this)"), s)).toBe(true);
  });

  it("returns the row's file for file(path)", () => {
    expect(run('file("Categories/Books")')).toEqual(new FileRef(books));
  });
});

describe("dates", () => {
  it.each<[string, Value]>([
    ['date("2024-12-01") + "1M" + "4h" + "3m"', new Date("2025-01-01T04:03:00Z")],
    ['date("2024-01-31") + "1d"', new Date("2024-02-01T00:00:00Z")],
    ['date("2024-01-01") + "1 year"', new Date("2025-01-01T00:00:00Z")],
    ["today()", new Date("2025-01-15T00:00:00Z")],
    ["now()", new Date("2025-01-15T12:00:00Z")],
    ['date("2024-05-06 07:08:09").hour', 7],
    ['date("2024-05-06").format("YYYY-MM-DD")', "2024-05-06"],
    ['date("2024-05-06").format("MMM D, YYYY [at] h A")', "May 6, 2024 at 12 AM"],
    ['date("2024-05-06T13:14:15").time()', "13:14:15"],
    ['last > date("2024-01-01")', true],
    ['last < date("2024-01-01")', false],
    ['date(last) == date("2024-02-01")', true],
    ['last > now() - "1 year"', true],
    ['file.mtime > now() - "60d"', false],
    ['(now() - date("2024-01-15")).days > 365', true],
    ['(now() - "2000-01-15").years.floor()', 25],
  ])("%s → %j", (source, expected) => {
    expect(run(source)).toEqual(expected);
  });

  it("subtracts two dates into a duration", () => {
    expect(run('date("2024-01-03") - date("2024-01-01")')).toEqual(new Duration(2 * 86_400_000));
  });

  it("parses duration text with M for months and m for minutes", () => {
    expect(parseDuration("1M")?.ms).toBe(30 * 86_400_000);
    expect(parseDuration("1m")?.ms).toBe(60_000);
    expect(parseDuration("2 weeks")?.ms).toBe(14 * 86_400_000);
    expect(parseDuration("soon")).toBeUndefined();
  });

  it("formats with literal text in brackets", () => {
    expect(formatDate(new Date("2024-01-02T15:04:05Z"), "[Y]YYYY dddd HH:mm:ss a")).toBe("Y2024 Tuesday 15:04:05 pm");
  });
});

describe("unknown functions fail closed", () => {
  it.each([
    "random()",
    "html('<b>x</b>')",
    'title.matches("x")',
    "file.backlinks.length > 0",
    "rating.pow(2)",
    "formula.double()",
  ])("%s throws UnsupportedError", (source) => {
    expect(() => run(source)).toThrow(UnsupportedError);
  });
});

describe("no code execution", () => {
  it.each([
    "constructor.constructor('return process')()",
    "title.constructor",
    "__proto__",
    "toString.call(1)",
    "process.exit()",
    "globalThis",
    "require('fs')",
  ])("%s does not reach JavaScript", (source) => {
    let result: Value | Error;
    try {
      result = run(source);
    } catch (error) {
      result = error as Error;
    }
    expect(result instanceof UnsupportedError || result instanceof EvaluationError || result === null).toBe(true);
  });

  it.each(["1 +", "a b", "'open", "f(", "1 ? 2 : 3", "x => x", "a = 1", "`t`", "{}", "/re/.test(x)"])(
    "rejects %s as a syntax error",
    (source) => {
      expect(() => parseExpression(source)).toThrow(ExpressionSyntaxError);
    },
  );
});
