// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { Sharing } from "@otter/contracts/drive";
import { ShareDialogHost, requestShare } from "./share-dialog";

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("#/lib/api", () => ({ api }));
vi.mock("#/lib/auth-client", () => ({
  authClient: {
    useSession: () => ({
      data: { user: { id: "chris", email: "chris@example.com" } },
    }),
  },
}));
vi.mock("../folders", () => ({ announceSharingChanged: vi.fn() }));

const sharing: Sharing = {
  resource: {
    type: "artifact",
    id: "doc",
    name: "Q3 roadmap",
    folderKind: null,
  },
  drive: { id: "home", name: "My Drive", kind: "personal", memberCount: 1 },
  owner: {
    userId: "chris",
    email: "chris@example.com",
    name: "Chris",
    image: null,
  },
  role: "owner",
  canShare: true,
  people: [
    {
      id: "share-1",
      userId: "alex",
      email: "alex@example.com",
      name: "Alex",
      image: null,
      role: "viewer",
      inheritedFrom: { id: "projects", name: "Projects" },
      viaLink: false,
    },
  ],
  link: null,
  inheritedLink: null,
};

function renderHost(folderId?: string) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ShareDialogHost />
    </QueryClientProvider>,
  );
  act(() =>
    requestShare({
      type: "artifact",
      id: "doc",
      name: "Q3 roadmap",
      url: "http://drive.test/chris/a/q3-roadmap/",
      folderId,
    }),
  );
}

beforeEach(() => {
  api.mockReset();
  api.mockImplementation(async (path: string, init?: { method?: string }) =>
    path.startsWith("/api/v1/people")
      ? { data: [] }
      : {
          data: sharing,
          ...(init?.method === "POST" ? { notified: true } : {}),
        },
  );
});
afterEach(cleanup);

describe("ShareDialog", () => {
  it("lists the owner and inherited access, read-only", async () => {
    renderHost();
    expect(await screen.findByText("Share “Q3 roadmap”")).not.toBeNull();
    expect(await screen.findByText("Owner")).not.toBeNull();
    expect(screen.getByText(/Access from “Projects”/)).not.toBeNull();
    // Inherited access changes on the folder, not here.
    expect(screen.queryByRole("button", { name: /^Viewer/ })).toBeNull();
    expect(screen.getByText("Restricted")).not.toBeNull();
  });

  it("shares with an address typed but not yet added", async () => {
    renderHost();
    const input = await screen.findByRole("combobox", {
      name: "Add people by email",
    });
    fireEvent.change(input, { target: { value: "Sam@Example.com" } });
    fireEvent.click(await screen.findByRole("button", { name: "Send" }));
    await vi.waitFor(() =>
      expect(api).toHaveBeenCalledWith(
        "/api/v1/artifacts/doc/sharing/people",
        expect.objectContaining({ method: "POST" }),
      ),
    );
    const post = api.mock.calls.find((call) => call[1]?.method === "POST")!;
    expect(JSON.parse(post[1].body as string)).toEqual({
      emails: ["sam@example.com"],
      role: "editor",
      notify: true,
    });
  });

  it("turns typed addresses into chips and rejects what isn’t one", async () => {
    renderHost();
    const input = await screen.findByRole("combobox", {
      name: "Add people by email",
    });
    fireEvent.change(input, { target: { value: "not-an-email" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await screen.findByRole("alert")).not.toBeNull();
    fireEvent.change(input, { target: { value: "sam@example.com" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await screen.findByRole("button", { name: "Remove sam@example.com" })).not.toBeNull();
  });

  it("submits a paste and an uncommitted draft once, with its folder and message", async () => {
    renderHost("projects");
    const input = await screen.findByRole("combobox");
    fireEvent.paste(input, {
      clipboardData: { getData: () => "Sam@example.com; <lee@example.org>, sam@example.com" },
    });
    fireEvent.change(input, { target: { value: "Kim@example.com" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
      target: { value: "  Please review  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await vi.waitFor(() =>
      expect(api).toHaveBeenCalledWith("/api/v1/artifacts/doc/sharing/people", {
        method: "POST",
        folderId: "projects",
        body: JSON.stringify({
          emails: ["sam@example.com", "lee@example.org", "kim@example.com"],
          role: "editor",
          notify: true,
          message: "Please review",
        }),
      }),
    );
    expect(await screen.findByRole("button", { name: "Done" })).toBeTruthy();
  });

  it("allows a direct viewer to remove only their own access and closes after an empty response", async () => {
    const self = {
      ...sharing.people[0]!,
      id: "my/share",
      userId: "chris",
      name: "Chris",
      email: "chris@example.com",
      inheritedFrom: null,
    };
    api
      .mockResolvedValueOnce({
        data: {
          ...sharing,
          owner: sharing.people[0],
          people: [self],
          role: "viewer",
          canShare: false,
        },
      })
      .mockResolvedValueOnce(undefined);
    renderHost();
    fireEvent.click(await screen.findByRole("button", { name: "Viewer" }));
    const leave = await screen.findByRole("menuitem", { name: "Remove my access" });
    expect(screen.queryByRole("menuitem", { name: /Editor/ })).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    fireEvent.click(leave);
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api).toHaveBeenCalledWith("/api/v1/artifacts/doc/sharing/people/my%2Fshare", {
      method: "DELETE",
      folderId: undefined,
    });
  });
});
