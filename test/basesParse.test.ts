import { describe, it, expect } from "vitest";
import { BaseSyntaxError, parseBase } from "../src/bases/base.js";

/** Shaped like the example on the Bases syntax help page. */
const HELP_EXAMPLE = `
filters:
  or:
    - file.hasTag("tag")
    - and:
        - file.hasTag("book")
        - file.hasLink("Textbook")
    - not:
        - file.hasTag("book")
        - file.inFolder("Required Reading")
formulas:
  formatted_price: 'if(price, price.toFixed(2) + " dollars")'
  ppu: "(price / age).toFixed(2)"
properties:
  status:
    displayName: Status
  formula.formatted_price:
    displayName: "Price"
  file.ext:
    displayName: Extension
summaries:
  customAverage: 'values.mean().round(3)'
views:
  - type: table
    name: "My table"
    limit: 10
    groupBy:
      property: note.age
      direction: DESC
    filters:
      and:
        - 'status != "done"'
        - or:
            - "formula.ppu > 5"
            - "price > 2.1"
    order:
      - file.name
      - file.ext
      - note.age
      - formula.ppu
      - formula.formatted_price
    summaries:
      formula.ppu: Average
`;

/** Shaped like the category bases in kepano's vault. */
const CATEGORY = `
filters:
  and:
    - categories.contains(link("Books"))
    - '!file.name.contains("Template")'
properties:
  note.author:
    displayName: Author
views:
  - type: table
    name: Books
    order:
      - file.name
      - author
    sort:
      - property: file.name
        direction: ASC
  - type: cards
    name: Shelf
    sort:
      - column: note.created
        direction: DESC
    columnSize:
      file.name: 287
    image: note.cover
`;

describe("parseBase", () => {
  it("reads the help page example", () => {
    const base = parseBase(HELP_EXAMPLE);
    expect(base.filters).toEqual({
      kind: "or",
      filters: [
        { kind: "expression", source: 'file.hasTag("tag")' },
        {
          kind: "and",
          filters: [
            { kind: "expression", source: 'file.hasTag("book")' },
            { kind: "expression", source: 'file.hasLink("Textbook")' },
          ],
        },
        {
          kind: "not",
          filters: [
            { kind: "expression", source: 'file.hasTag("book")' },
            { kind: "expression", source: 'file.inFolder("Required Reading")' },
          ],
        },
      ],
    });
    expect(base.formulas).toEqual({
      formatted_price: 'if(price, price.toFixed(2) + " dollars")',
      ppu: "(price / age).toFixed(2)",
    });
    expect(base.displayNames).toEqual({
      status: "Status",
      "formula.formatted_price": "Price",
      "file.ext": "Extension",
    });
    expect(base.views).toEqual([
      {
        type: "table",
        name: "My table",
        limit: 10,
        groupBy: { property: "note.age", descending: true },
        filters: {
          kind: "and",
          filters: [
            { kind: "expression", source: 'status != "done"' },
            {
              kind: "or",
              filters: [
                { kind: "expression", source: "formula.ppu > 5" },
                { kind: "expression", source: "price > 2.1" },
              ],
            },
          ],
        },
        order: ["file.name", "file.ext", "note.age", "formula.ppu", "formula.formatted_price"],
        sort: [],
      },
    ]);
  });

  it("reads a category base with several views and ignores unknown keys", () => {
    const base = parseBase(CATEGORY);
    expect(base.views.map((v) => [v.type, v.name])).toEqual([
      ["table", "Books"],
      ["cards", "Shelf"],
    ]);
    expect(base.views[0]!.sort).toEqual([{ property: "file.name", descending: false }]);
    // Some real vaults write `column` where the docs write `property`.
    expect(base.views[1]!.sort).toEqual([{ property: "note.created", descending: true }]);
    expect(base.views[1]!.order).toEqual([]);
  });

  it("reads the older display key for header names", () => {
    expect(parseBase("display:\n  note.genre: Genre\n").displayNames).toEqual({ "note.genre": "Genre" });
  });

  it("reads a bare list of filters as and", () => {
    expect(parseBase("filters:\n  - a > 1\n  - b\n").filters).toEqual({
      kind: "and",
      filters: [
        { kind: "expression", source: "a > 1" },
        { kind: "expression", source: "b" },
      ],
    });
  });

  it("gives an empty base one table of file names", () => {
    expect(parseBase("").views).toEqual([
      { type: "table", name: "Table", filters: undefined, order: [], sort: [], limit: undefined, groupBy: undefined },
    ]);
  });

  it.each([
    ["not YAML", "views: [\n"],
    ["a scalar", "just text"],
    ["a list", "- a\n- b\n"],
    ["views not a list", "views: {}"],
    ["a view not a mapping", "views:\n  - table\n"],
    ["a filter with two combinators", "filters:\n  and: [a]\n  or: [b]\n"],
    ["a combinator without a list", "filters:\n  and: a\n"],
    ["a sort without a property", "views:\n  - sort:\n      - direction: ASC\n"],
  ])("rejects %s", (_, source) => {
    expect(() => parseBase(source)).toThrow(BaseSyntaxError);
  });
});
