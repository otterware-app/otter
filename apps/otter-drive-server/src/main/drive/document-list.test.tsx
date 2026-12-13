// @vitest-environment jsdom

import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { DocumentList } from "./document-list";
import { requestOpenSearch } from "./list-heading";
import { artifact, folder } from "./test-fixtures";

const { navigate, useDrive } = vi.hoisted(() => ({ navigate: vi.fn(), useDrive: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigate,
  Link: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../drive-context", () => ({ useDrive }));
vi.mock("./upload-dialog", () => ({ requestUpload: vi.fn() }));

const team = folder("team", null);
const documents = [artifact({ slug: "notes", title: "Notes", folderId: team.id })];

function renderList(selectedSlug: string | null, q?: string) {
  const change = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <DocumentList
        folderDocuments={documents}
        loading={false}
        error={null}
        search={{ q }}
        selectedSlug={selectedSlug}
        goUp={null}
        onNewFolder={vi.fn()}
        onSearchChange={change}
      />
    </QueryClientProvider>,
  );
  return change;
}

beforeEach(() => {
  vi.clearAllMocks();
  useDrive.mockReturnValue({
    folder: team,
    folders: [team],
    sharedView: false,
    sharedListed: [],
    documents,
  });
});
afterEach(cleanup);

describe("Drive list search", () => {
  it("honors a pending search request when the pane opens and replaces history on typing", async () => {
    requestOpenSearch();
    const change = renderList(null);
    const input = await screen.findByRole("textbox", { name: "Search documents" });
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: "Not" } });
    expect(change).toHaveBeenCalledWith({ q: "Not" }, true);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(navigate).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "/$folderSlug/a/$slug",
        params: { folderSlug: team.slug, slug: "notes" },
        replace: false,
      }),
    );
  });

  it("keeps the open document on ArrowDown and opens the first result on Enter", () => {
    renderList("other", "Notes");
    const input = screen.getByRole("textbox", { name: "Search documents" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(navigate).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(navigate).toHaveBeenCalledWith(
      expect.objectContaining({ params: { folderSlug: team.slug, slug: "notes" } }),
    );
  });

  it("clears a URL query and disables creation for a viewer", () => {
    useDrive.mockReturnValue({
      folder: { ...team, role: "viewer" },
      folders: [team],
      sharedView: false,
      sharedListed: [],
      documents,
    });
    const change = renderList(null, "Notes");
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(change).toHaveBeenCalledWith({ q: undefined }, true);
    expect(
      screen.getByRole("button", { name: "New folder or upload" }).hasAttribute("disabled"),
    ).toBe(true);
  });
});
