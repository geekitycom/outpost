import { describe, it, expect } from "vitest";
import { selectSection } from "../src/render/embeds.js";
import { parseWikilink } from "../src/wikilinks.js";

const section = (body: string, embed: string) =>
  selectSection(body, parseWikilink(embed)!.link);

describe("selectSection", () => {
  it("returns the whole body with no heading or block", () => {
    expect(section("a\n\n# b\n", "![[N]]")).toBe("a\n\n# b\n");
  });

  it("matches a heading by its slug, ignoring case and punctuation", () => {
    const body = "# Top\n\n## What's New?\n\nnew\n\n## Old\n\nold\n";
    expect(section(body, "![[N#what's new]]")).toBe("## What's New?\n\nnew\n\n");
    expect(section(body, "![[N#WHATS NEW]]")).toBe("## What's New?\n\nnew\n\n");
  });

  it("ends a section at a higher-level heading and keeps setext headings", () => {
    const body = "Part\n----\n\ntext\n\n#### Deep\n\ndeep\n\nNext\n====\n\nafter\n";
    expect(section(body, "![[N#Part]]")).toBe("Part\n----\n\ntext\n\n#### Deep\n\ndeep\n\n");
  });

  it("uses the last heading of a heading path", () => {
    expect(section("# A\n\n## B\n\nb\n", "![[N#A#B]]")).toBe("## B\n\nb\n");
  });

  it("finds a block inside a callout, or a loose list item", () => {
    expect(section("> [!note]\n> Inside. ^in\n", "![[N#^in]]")).toBe("Inside. ^in");
    expect(section("- one ^one\n\n- two\n", "![[N#^one]]")).toBe("- one ^one\n\n");
  });

  it("returns undefined for a missing heading or block", () => {
    expect(section("# A\n", "![[N#B]]")).toBeUndefined();
    expect(section("text ^a\n", "![[N#^b]]")).toBeUndefined();
  });
});
