import * as S from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import { documentKind, driveSearchSchema, inView, visibleDocuments } from "./documents";
import { artifact } from "./test-fixtures";

const readDriveSearch = S.decodeUnknownSync(driveSearchSchema);

describe("drive URL state", () => {
  it("accepts shareable list controls", () => {
    expect(
      readDriveSearch({
        q: " roadmap ",
        sort: "az",
        view: "archived",
        kind: "spreadsheets",
      }),
    ).toEqual({
      q: " roadmap ",
      sort: "az",
      view: "archived",
      kind: "spreadsheets",
    });
  });

  it("drops invalid enumerated URL state", () => {
    expect(readDriveSearch({ sort: "oldest", view: "grid", kind: "audio" })).toEqual({
      sort: undefined,
      view: undefined,
      kind: undefined,
    });
  });
});

describe("documents", () => {
  it("knows a document by its entry file", () => {
    expect(documentKind(artifact({ entryPath: "notes.md" }))).toBe("documents");
    expect(documentKind(artifact({ entryPath: "q3.XLSX" }))).toBe("spreadsheets");
    expect(documentKind(artifact({ entryPath: "site/index.html" }))).toBe("pages");
    expect(documentKind(artifact({ entryPath: "logo.svg" }))).toBe("images");
    expect(documentKind(artifact({ entryPath: "demo.MOV" }))).toBe("videos");
    expect(documentKind(artifact({ entryPath: "bundle.zip" }))).toBe("other");
  });

  it("puts archived documents only in Archived, and recent ones in this week", () => {
    const now = Date.parse("2026-09-30T12:00:00.000Z");
    const recent = artifact({ updatedAt: "2026-09-29T12:00:00.000Z" });
    const old = artifact({ updatedAt: "2026-08-01T12:00:00.000Z" });
    const archived = artifact({ archivedAt: "2026-09-29T12:00:00.000Z" });
    expect(inView(recent, "recent", now)).toBe(true);
    expect(inView(old, "recent", now)).toBe(false);
    expect(inView(archived, "all", now)).toBe(false);
    expect(inView(archived, "archived", now)).toBe(true);
  });

  it("searches, filters by kind and sorts", () => {
    const list = [
      artifact({
        slug: "b",
        title: "Budget",
        entryPath: "budget.csv",
        updatedAt: "2026-09-02T00:00:00.000Z",
      }),
      artifact({
        slug: "a",
        title: "Atlas",
        description: "maps",
        updatedAt: "2026-09-03T00:00:00.000Z",
      }),
      artifact({
        slug: "c",
        title: "Charter",
        entryPath: "charter.md",
        updatedAt: "2026-09-01T00:00:00.000Z",
      }),
    ];
    expect(visibleDocuments(list, {}).map((item) => item.slug)).toEqual(["a", "b", "c"]);
    expect(visibleDocuments(list, { sort: "az" }).map((item) => item.slug)).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(visibleDocuments(list, { sort: "za" }).map((item) => item.slug)).toEqual([
      "c",
      "b",
      "a",
    ]);
    expect(visibleDocuments(list, { q: "MAPS" }).map((item) => item.slug)).toEqual(["a"]);
    expect(visibleDocuments(list, { kind: "spreadsheets" }).map((item) => item.slug)).toEqual([
      "b",
    ]);
  });
});
