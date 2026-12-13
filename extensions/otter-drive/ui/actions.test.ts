import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { driveApi, type DriveArtifact, type DriveFolder } from "../shared/api";
import { downloadDocument, folderActions, shareDocument } from "./actions";

const { share, toast } = vi.hoisted(() => ({
  share: vi.fn(),
  toast: { loading: vi.fn(() => "progress"), update: vi.fn(), close: vi.fn() },
}));
vi.mock("@otter/otter-web/extension-kit", () => ({ openLink: vi.fn() }));
vi.mock("@otter/ui/components/toast", () => ({ toast }));
vi.mock("./share", () => ({ share }));

const document: DriveArtifact = {
  id: "doc-id",
  folderId: "parent-id",
  slug: "budget",
  title: "Budget",
  description: "",
  role: "viewer",
  shared: true,
  archived: false,
  updatedAt: "2026-09-01",
  url: "https://example.org/budget",
  versionCount: 3,
  thumbnailUrl: null,
  current: null,
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("Drive actions", () => {
  it("uses the current scope for sharing, leaving a direct share independent of its parent", () => {
    shareDocument(document, undefined);
    const target = { type: "artifact", id: document.id, name: document.title, url: document.url };
    expect(share).toHaveBeenLastCalledWith(target);
    shareDocument(document, "selected");
    expect(share).toHaveBeenLastCalledWith({ ...target, folderId: "selected" });
  });

  it("forwards the selected download version and dismisses a cancelled save without a success toast", async () => {
    const download = vi
      .spyOn(driveApi, "download")
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    downloadDocument(document, undefined, 2);
    expect(download).toHaveBeenCalledWith(document.id, undefined, 2);
    await vi.waitFor(() => expect(toast.close).toHaveBeenCalledWith("progress"));
    expect(toast.update).not.toHaveBeenCalled();
    downloadDocument(document, "selected", null);
    expect(download).toHaveBeenLastCalledWith(document.id, "selected", undefined);
    await vi.waitFor(() =>
      expect(toast.update).toHaveBeenCalledWith("progress", "success", "Downloaded"),
    );
  });

  it("keeps folder, drive and viewer permissions distinct in the menus", () => {
    const actions = (role: DriveFolder["role"], kind: DriveFolder["kind"]) =>
      folderActions({
        id: "team",
        slug: "team",
        name: "Team",
        kind,
        role,
        parentId: kind === "folder" ? "parent" : null,
        shared: false,
      })
        .filter((action) => "run" in action)
        .map((action) => action.id);
    expect(actions("viewer", "folder")).toEqual(["share"]);
    expect(actions("editor", "folder")).toEqual(["new", "share", "rename"]);
    expect(actions("owner", "folder")).toEqual(["new", "share", "rename", "move", "delete"]);
    expect(actions("owner", "personal")).toEqual(["new"]);
    expect(actions("owner", "shared")).toEqual(["new", "share"]);
  });
});
