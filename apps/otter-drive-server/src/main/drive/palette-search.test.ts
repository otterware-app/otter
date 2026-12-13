import { describe, expect, it } from "vite-plus/test";
import { paletteDocuments } from "./palette-search";
import { artifact, folder, sharedItem } from "./test-fixtures";

describe("command palette documents", () => {
  it("starts with five recent documents from the active folder and limits ranked results to twelve", () => {
    const team = folder("team", null);
    const documents = Array.from({ length: 14 }, (_, index) =>
      artifact({
        folderId: team.id,
        slug: String(index),
        title: "Doc " + index,
        updatedAt: "2026-09-" + String(index + 1).padStart(2, "0"),
      }),
    );
    const folders = [{ folder: team, path: "Team", documents }];
    expect(paletteDocuments(folders, [], null, "")).toEqual([]);
    expect(paletteDocuments(folders, [], team, "  ").map((match) => match.artifact.slug)).toEqual([
      "13",
      "12",
      "11",
      "10",
      "9",
    ]);
    expect(paletteDocuments(folders, [], null, "doc")).toHaveLength(12);
    expect(documents[0]?.slug).toBe("0");
  });

  it("includes direct shares only outside reachable folders and preserves the link slug", () => {
    const team = folder("team", null);
    const local = artifact({ slug: "local", folderId: team.id });
    const external = artifact({ slug: "external", folderId: "hidden" });
    const matches = paletteDocuments(
      [{ folder: team, path: "My Drive › Team", documents: [local] }],
      [sharedItem(local, team.slug), sharedItem(external, "somewhere-else")],
      null,
      "doc",
    );
    expect(matches).toMatchObject([
      { artifact: local, folderSlug: team.slug, description: "My Drive › Team · local" },
      {
        artifact: external,
        folderSlug: "somewhere-else",
        description: "Shared with me · external",
      },
    ]);
  });
});
