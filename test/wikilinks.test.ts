import { describe, it, expect } from "vitest";
import { parseWikilink, resolveWikilink, slugify } from "../src/wikilinks.js";

const vault = [
  "A.md",
  "Folder/A.md",
  "Folder/B.md",
  "Folder/Deep/C.md",
  "Other/C.md",
  "x/folder/Note.md",
  "afolder/Note.md",
  "Notes/Café.md",
  "files/report.pdf",
  "img/pic.png",
  "Plain",
  "Plain.md",
  "zeta/Dup.md",
  "alpha/Dup.md",
  "one/two/Dup.md",
];

describe("resolveWikilink", () => {
  it.each([
    // [target, source, expected]
    ["A", "Folder/B.md", "A.md"], // root wins over the sibling Folder/A.md
    ["Folder/A", "B.md", "Folder/A.md"], // path-qualified
    ["./A", "Folder/B.md", "Folder/A.md"], // relative to the source folder
    ["../A", "Folder/Deep/C.md", "Folder/A.md"],
    ["./Deep/C", "Folder/B.md", "Folder/Deep/C.md"],
    ["/A", "Folder/B.md", "A.md"], // vault-root only
    ["/B", "Folder/A.md", undefined], // `/` never searches folders
    ["./B", "A.md", undefined], // relative never searches folders
    ["a", "x.md", "A.md"], // case-insensitive
    ["folder/a", "x.md", "Folder/A.md"],
    ["Café", "x.md", "Notes/Café.md"], // NFD target, NFC file
    ["A.md", "x.md", "A.md"], // `.md` written out
    ["Folder/B.md", "x.md", "Folder/B.md"],
    ["report.pdf", "x.md", "files/report.pdf"], // non-Markdown with extension
    ["report", "x.md", undefined], // no `.md` to append to a pdf
    ["pic.png", "x.md", "img/pic.png"],
    ["folder/Note", "x.md", "x/folder/Note.md"], // whole-segment suffix only
    ["Note", "x.md", "afolder/Note.md"], // shallower of the two matches
    ["older/Note", "x.md", undefined], // not a segment boundary
    ["C", "x.md", "Other/C.md"], // depth beats alphabetical
    ["Dup", "x.md", "alpha/Dup.md"], // same depth, alphabetical by path
    ["Dup", "one/Source.md", "one/two/Dup.md"], // shared folder beats depth (seen in Obsidian)
    ["Dup", "zeta/Source.md", "zeta/Dup.md"], // the same link from elsewhere
    ["C", "Folder/B.md", "Folder/Deep/C.md"], // nearer the source beats shallower
    ["Plain", "x.md", "Plain"], // as written before `.md` appended
    ["Missing", "x.md", undefined],
    ["../A", "B.md", undefined], // `..` escaping the vault
    ["../../A", "Folder/B.md", undefined],
    ["", "x.md", undefined],
  ])("%s from %s → %s", (target, source, expected) => {
    expect(resolveWikilink(target, source, vault)).toBe(expected);
  });
});

describe("parseWikilink", () => {
  it.each([
    ["[[Note]]", { embed: false, target: "Note", headings: [], block: undefined, alias: undefined }],
    ["[[Note|Alias]]", { embed: false, target: "Note", headings: [], block: undefined, alias: "Alias" }],
    ["[[Note\\|Alias]]", { embed: false, target: "Note", headings: [], block: undefined, alias: "Alias" }],
    ["[[Note#Head]]", { embed: false, target: "Note", headings: ["Head"], block: undefined, alias: undefined }],
    ["[[Note#A#B|x]]", { embed: false, target: "Note", headings: ["A", "B"], block: undefined, alias: "x" }],
    ["[[#Head]]", { embed: false, target: "", headings: ["Head"], block: undefined, alias: undefined }],
    ["[[Note#^abc123]]", { embed: false, target: "Note", headings: [], block: "abc123", alias: undefined }],
    ["![[pic.png|alt|300]]", { embed: true, target: "pic.png", headings: [], block: undefined, alias: "alt|300" }],
  ])("%s", (src, link) => {
    expect(parseWikilink(src)?.link).toEqual(link);
  });

  it("rejects text that is not a wikilink", () => {
    expect(parseWikilink("[[]]")).toBeUndefined();
    expect(parseWikilink("[Note]")).toBeUndefined();
    expect(parseWikilink("x [[Note]]")).toBeUndefined();
  });
});

describe("slugify", () => {
  it.each([
    ["Hello World", "hello-world"],
    ["  Spaced   out  ", "spaced-out"],
    ["What's new? (2024)", "whats-new-2024"],
    ["Café Ünïcode", "café-ünïcode"],
    ["already-hyphen", "already-hyphen"],
    ["!!!", ""],
  ])("%s → %s", (text, slug) => {
    expect(slugify(text)).toBe(slug);
  });
});
