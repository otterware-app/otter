import { describe, expect, it } from "vite-plus/test";
import { folderEntries, nextDocument, sharedEntries, type DocumentEntry } from "./list-entries";
import { artifact, folder, sharedItem } from "./test-fixtures";

const team = folder("team", null);
const reports = folder("reports", team.id);
const budget = artifact({
  slug: "budget",
  folderId: team.id,
  title: "Budget",
  entryPath: "q1.xlsx",
});
const notes = artifact({
  slug: "notes",
  folderId: team.id,
  title: "Notes",
  description: "Budget plans",
});

describe("folder entries", () => {
  it("shows direct children before active documents, hiding folders for a kind or archive", () => {
    const folders = [team, reports, folder("drafts", reports.id)];
    const archive = artifact({ archivedAt: "2026-09-30" });
    const documents = [budget, archive, notes];
    expect(folderEntries(team, folders, documents, { sort: "za" })).toMatchObject({
      totalInView: 3,
      entries: [{ folder: reports }, { artifact: notes }, { artifact: budget }],
    });
    expect(
      folderEntries(team, folders, documents, { kind: "spreadsheets", q: " BUDGET " }),
    ).toMatchObject({
      totalInView: 2,
      entries: [{ artifact: budget, folderId: team.id, folderSlug: team.slug }],
    });
    expect(folderEntries(team, folders, documents, { view: "archived" })).toMatchObject({
      totalInView: 1,
      entries: [{ artifact: archive }],
    });
  });

  it("opens an endpoint from no selection and replaces history only while stepping", () => {
    const { entries } = folderEntries(team, [team, reports], [notes, budget], { sort: "az" });
    const rows = entries.filter((entry): entry is DocumentEntry => entry.type === "document");
    expect(nextDocument(rows, null, 1)).toEqual({ entry: rows[0], replace: false });
    expect(nextDocument(rows, "filtered-out", -1)).toEqual({ entry: rows[1], replace: false });
    expect(nextDocument(rows, "budget", 1)).toEqual({ entry: rows[1], replace: true });
    expect(nextDocument(rows, "budget", -1)).toBeNull();
    expect(nextDocument(rows, "notes", 1)).toBeNull();
    expect(nextDocument([], null, 1)).toBeNull();
  });
});

describe("Shared with me", () => {
  const personal = artifact({ ...notes, folderId: "private" });
  const listed = [
    sharedItem(budget, team.slug),
    sharedItem(personal, "external", "2026-09-03"),
    sharedItem(reports, team.slug),
  ];

  it("sorts by share date within each group and keeps a direct share scoped to its document", () => {
    expect(sharedEntries([team], listed, {}).entries).toMatchObject([
      { type: "folder", folder: reports },
      {
        artifact: personal,
        folderSlug: "external",
        folderId: undefined,
        sharedBy: { at: "2026-09-03" },
      },
      { artifact: budget, folderSlug: team.slug, folderId: team.id },
    ]);
  });

  it("matches descriptions and sorts by title without losing the total count", () => {
    expect(sharedEntries([team], listed, { q: "BUDGET", sort: "az" })).toMatchObject({
      totalInView: 3,
      entries: [{ artifact: budget }, { artifact: personal }],
    });
    expect(sharedEntries([team], listed, { kind: "spreadsheets" }).entries).toMatchObject([
      { artifact: budget },
    ]);
  });
});
