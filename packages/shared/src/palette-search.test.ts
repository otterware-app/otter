import { describe, expect, it } from "vite-plus/test";
import { matchScore, rankMatches } from "./palette-search.ts";

describe("command palette ranking", () => {
  it("prefers title starts, then word starts, then metadata, then substrings, preserving ties", () => {
    const items = [
      { title: "Typeface" },
      { title: "Slides", keywords: "face" },
      { title: "New façade" },
      { title: "New face" },
      { title: "Faces" },
      { title: "Face it" },
    ];
    expect(rankMatches(items, " FACE ").map((item) => item.title)).toEqual([
      "Faces",
      "Face it",
      "New face",
      "Slides",
      "Typeface",
    ]);
  });

  it("supports multiple Unicode word prefixes in any order", () => {
    const items = [{ title: "Budget", description: "Équipe" }, { title: "Équipe-Budget" }];
    expect(rankMatches(items, "bud équ")).toEqual([items[1], items[0]]);
  });

  it("keeps the original order when cleared and drops misses when searching", () => {
    const items = [
      { title: "Beta", id: 2 },
      { title: "Alpha", id: 1 },
    ];
    expect(rankMatches(items, "   ")).toEqual(items);
    expect(matchScore(items[0]!, "")).toBe(1);
    expect(matchScore(items[0]!, "DELTA")).toBe(0);
    expect(rankMatches(items, "delta")).toEqual([]);
    expect(rankMatches(items, " ALP ")).toEqual([items[1]]);
  });

  it("scores metadata above a substring and never mutates the source order", () => {
    const head = { title: "Meeting notes", description: "Design" };
    const middle = { title: "Redesign" };
    const items = [middle, head];
    expect(matchScore(head, "design")).toBe(2);
    expect(matchScore(middle, "design")).toBe(1);
    expect(rankMatches(items, "design")).toEqual([head, middle]);
    expect(items).toEqual([middle, head]);
  });
});
