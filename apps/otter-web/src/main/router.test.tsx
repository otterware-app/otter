import { testPort } from "@otter/client/testing";
// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { Outlet, RouterProvider, useMatch } from "@tanstack/react-router";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { messagesQuery } from "@otter/extension-mail/client/hooks";
import { setHost } from "@otter/client/host";
import { defineExtension } from "@otterware/sdk";
import { extensionState, replaceCatalogExtensions } from "./extensions/registry";
import { setModuleVisible, syncInstalledPreferences } from "./modules/installed-preferences";

vi.mock("./extensions/builtins", () => ({ EXTENSIONS: [] }));
vi.mock("./root-view", () => ({ RootView: () => <Outlet /> }));
vi.mock("./home-view", () => ({ HomeView: () => <Location /> }));
vi.mock("./error-boundary-view", () => ({ ErrorBoundaryView: () => <div>Bad route</div> }));
vi.mock("@otter/extension-mail/client/hooks", () => ({
  accountsQuery: vi.fn(),
  messagesQuery: vi.fn(),
}));

function Location() {
  const item = useMatch({ from: "/mail/$space/$label/$messageId", shouldThrow: false });
  const list = useMatch({ from: "/mail/$space/$label", shouldThrow: false });
  const settings = useMatch({ from: "/mail/settings/$pane/$item", shouldThrow: false });
  return (
    <div>
      {item
        ? [item.params.mailbox, item.params.label, item.params.messageId].join(" ")
        : list
          ? [list.params.mailbox, list.params.label].join(" ")
          : settings
            ? [settings.params.pane, settings.params.item].join(" ")
            : "Home"}
    </div>
  );
}

afterEach(() => {
  cleanup();
  replaceCatalogExtensions([]);
  syncInstalledPreferences();
  localStorage.clear();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

it("resolves a cold link after registration, hidden sibling routes, and their Settings deep links", async () => {
  vi.stubGlobal("desktopBridge", {
    platform: "web",
    on: () => () => {},
    rpc: testPort(async () => {}),
  });
  vi.stubGlobal("scrollTo", vi.fn());
  const storage = new Map<string, string>();
  setHost({
    storage: {
      get: (key) => storage.get(key) ?? null,
      set: (key, value) => void storage.set(key, value),
    },
    focused: () => true,
    onFocusChange: () => () => {},
    onLeave: () => () => {},
    notice: () => () => {},
    agentMark: () => undefined,
  });
  const board = "ext-studio--tools--board";
  const notes = "ext-studio--tools--notes";
  window.history.replaceState(null, "", `/${board}/search/item-2`);
  const { router } = await import("./router");
  const modules = [
    { id: board, title: "Board", home: "today" },
    { id: notes, title: "Notes", home: "__all__" },
  ];
  const otter = defineExtension({
    apiVersion: 1,
    id: "studio.tools",
    name: "Studio",
    description: "Studio tools",
    dataUse: "Local",
    permissions: ["storage.local"],
    platforms: ["web"],
    contributes: {
      connectionProviders: [{ id: "notebook", title: "Notebook" }],
      modules: [{ id: "notes", title: "Notes" }],
    },
  });
  const release = { version: "1.0.0", sha256: "a".repeat(64), otter };
  syncInstalledPreferences({
    owner: "copy",
    revision: 1,
    developerMode: false,
    entries: [
      {
        id: otter.id,
        source: "directory",
        latest: release,
        installed: {
          release,
          grants: otter.permissions,
          enabled: true,
          connections: [],
          previous: null,
        },
      },
    ],
  });
  const Empty = () => null;
  const remove = replaceCatalogExtensions([
    {
      manifest: {
        ...otter,
        contributes: { modules, settings: modules },
      },
      modules: modules.map(({ id }) => ({
        id,
        Main: Empty,
        Sidebar: Empty,
        Icon: Empty,
        Settings: Empty,
      })),
    },
  ]);
  setModuleVisible(notes, false);
  expect(extensionState().visibleModules.map((module) => module.id)).toEqual([board]);
  render(<RouterProvider router={router} />);
  await screen.findByText(`__${board}__ search item-2`);
  await act(async () => {
    await router.navigate({ href: `/${notes}` });
  });
  await screen.findByText(`__${notes}__ __all__`);
  await act(async () => {
    await router.navigate({ href: `/settings/${notes}/sources` });
  });
  await screen.findByText(`${notes} sources`);
  remove();
  await act(async () => {
    await router.navigate({ href: `/${notes}/search` });
  });
  await screen.findByText("Home");
  expect(router.history.location.pathname).toBe("/");
  expect(messagesQuery).not.toHaveBeenCalled();
});
