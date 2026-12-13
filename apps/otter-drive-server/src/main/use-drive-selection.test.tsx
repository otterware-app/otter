// @vitest-environment jsdom

import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { DriveSearch } from "./drive/documents";
import { folder } from "./drive/test-fixtures";
import { useFolders } from "./folders";
import { useDriveSelection } from "./use-drive-selection";

vi.mock("./folders", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./folders")>()),
  useFolders: vi.fn(),
}));

const mine = folder("mine", null, "personal");
const shared = folder("design", "inaccessible");
const assets = folder("assets", shared.id);
const selectFolder = vi.fn(async (_id: string) => {});
const changeSearch = vi.fn();
const loaded = { activeFolder: mine, folders: [mine, shared, assets], selectFolder, loaded: true };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(useFolders).mockReturnValue(loaded);
});
afterEach(cleanup);

describe("Drive selection", () => {
  it("records the initial folder without pushing history and follows Back only to accessible folders", () => {
    const { rerender } = renderHook(
      (search: DriveSearch) => useDriveSelection({ kind: "home" }, search, changeSearch),
      { initialProps: {} },
    );
    expect(changeSearch).toHaveBeenCalledWith({ folder: mine.id }, true);
    rerender({ folder: "inaccessible" });
    expect(selectFolder).not.toHaveBeenCalled();
    rerender({ folder: assets.id });
    expect(selectFolder).toHaveBeenCalledWith(assets.id);
    expect(changeSearch).toHaveBeenCalledTimes(1);
  });

  it("waits for the folder list before treating an unknown document link as a direct share", () => {
    vi.mocked(useFolders).mockReturnValue({
      ...loaded,
      folders: [],
      activeFolder: null,
      loaded: false,
    });
    const { result, rerender } = renderHook(() =>
      useDriveSelection(
        { kind: "document", folderSlug: "outside", slug: "notes" },
        {},
        changeSearch,
      ),
    );
    expect(result.current.sharedView).toBe(false);
    vi.mocked(useFolders).mockReturnValue(loaded);
    rerender();
    expect(result.current).toMatchObject({ sharedView: true, folder: null });
    expect(selectFolder).not.toHaveBeenCalled();
  });

  it("opens the document's folder under the reachable root unless explicitly in Shared with me", () => {
    const document = { kind: "document" as const, folderSlug: assets.slug, slug: "notes" };
    const { result, rerender } = renderHook(
      (search: DriveSearch) => useDriveSelection(document, search, changeSearch),
      { initialProps: { view: "shared" } as DriveSearch },
    );
    expect(result.current).toMatchObject({ sharedView: true, folder: null });
    expect(selectFolder).not.toHaveBeenCalled();
    rerender({});
    expect(result.current).toMatchObject({
      folder: assets,
      drive: shared,
      parentFolder: shared,
      drives: [mine],
      inSharedFolder: true,
    });
    expect(selectFolder).toHaveBeenCalledWith(assets.id);
    expect(changeSearch).not.toHaveBeenCalled();
  });
});
