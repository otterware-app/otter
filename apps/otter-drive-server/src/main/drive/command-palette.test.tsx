// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { CommandPalette } from "./command-palette";
import { documentsQueryKey } from "./documents";
import { artifact, folder, sharedItem } from "./test-fixtures";

const { navigate, setTheme, useDrive } = vi.hoisted(() => ({
  navigate: vi.fn(),
  setTheme: vi.fn(),
  useDrive: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));
vi.mock("next-themes", () => ({ useTheme: () => ({ theme: "system", setTheme }) }));
vi.mock("#/lib/auth-client", () => ({
  authClient: { useSession: () => ({ data: { user: { id: "user" } } }) },
}));
vi.mock("#/lib/api", () => ({ api: vi.fn() }));
vi.mock("../drive-context", () => ({ useDrive }));
vi.mock("./upload-dialog", () => ({ requestUpload: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(Element.prototype, "scrollIntoView");
});

function openPalette() {
  const team = folder("team", null);
  const local = artifact({ title: "Budget", slug: "budget", folderId: team.id });
  const external = artifact({ title: "Budget slides", slug: "slides", folderId: "hidden" });
  const client = new QueryClient();
  client.setQueryData(documentsQueryKey(team.id, "active"), [local]);
  client.setQueryData(
    ["shared-with-me", "user"],
    [sharedItem(local, team.slug), sharedItem(external, "external")],
  );
  useDrive.mockReturnValue({
    folders: [team],
    folder: team,
    openFolder: vi.fn(),
    openShared: vi.fn(),
  });
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <CommandPalette onClose={onClose} onNewFolder={vi.fn()} onToggleSidebar={vi.fn()} />
    </QueryClientProvider>,
  );
  return { input: screen.getByRole("combobox"), onClose };
}

describe("Command palette", () => {
  it("navigates through distinct search results and opens a direct share at its own URL", () => {
    const { input, onClose } = openPalette();
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: "budget" } });
    expect(screen.getAllByRole("option")).toHaveLength(2);
    fireEvent.keyDown(input, { key: "ArrowUp" });
    const active = screen.getByRole("option", { selected: true });
    expect(active.textContent).toContain("Budget slides");
    expect(input.getAttribute("aria-activedescendant")).toBe(active.id);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onClose).toHaveBeenCalledOnce();
    expect(navigate).toHaveBeenCalledWith({
      to: "/$folderSlug/a/$slug",
      params: { folderSlug: "external", slug: "slides" },
    });
  });

  it("resets the highlight for each query, enters and leaves appearance, and closes on Escape", () => {
    const { input, onClose } = openPalette();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.change(input, { target: { value: "theme" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByRole("option", { selected: true }).textContent).toBe("System");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Backspace" });
    expect(screen.getByRole("option", { selected: true }).textContent).toContain("Budget");
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
    expect(setTheme).not.toHaveBeenCalled();
  });
});
