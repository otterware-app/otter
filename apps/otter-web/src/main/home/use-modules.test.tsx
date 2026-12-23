import { testPort } from "@otter/client/testing";
// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { setHost } from "@otter/client/host";
import { setModuleVisible } from "@otter/client/modules";
import { workspaceSpace } from "@otter/client/places";
import { replaceCatalogExtensions } from "../extensions/registry";
import type { UiExtension } from "../extensions/types";
import { moveRailModule, useRailModules } from "../modules/rail";
import type { HomeRoutes } from "./use-routes";
import { useHomeModules } from "./use-modules";

const commands = vi.hoisted(() => ({ current: {} as Record<string, () => boolean | void> }));
vi.mock("../keybindings/dispatch", () => ({
  useCommandHandlers: (handlers: typeof commands.current) => {
    commands.current = handlers;
  },
}));
vi.mock("../extensions/builtins", () => ({ EXTENSIONS: [] }));
vi.mock("@otter/client/usage", () => ({ countSpace: () => {}, trackSetting: () => {} }));

const orderKey = "otter:mode-order";
const go = vi.fn();
const board = "workspace:board";
const notes = "workspace:notes";
const drafts = "workspace:drafts";
const savedOrder = [board, notes, drafts];

function studio(): UiExtension {
  const modules = [
    { id: "board", title: "Board", home: "today" },
    { id: "notes", title: "Notes", home: "search" },
    { id: "drafts", title: "Drafts", home: "new" },
  ];
  const Empty = () => null;
  return {
    manifest: {
      apiVersion: 1,
      id: "studio",
      name: "Studio",
      description: "Studio tools",
      dataUse: "Local",
      contributes: { modules },
    },
    modules: modules.map(({ id }) => ({ id, Icon: Empty, Main: Empty, Sidebar: Empty })),
  };
}

function useScreen({ id, label, item }: { id: string; label: string; item: string }) {
  const mailbox = workspaceSpace(id);
  const routes: HomeRoutes = {
    space: { kind: "workspace", id: mailbox, workspace: id },
    mailLoc: { mailbox, label, messageId: item, account: null, focusId: null },
    initialized: true,
    go,
    leaveSettings: vi.fn(),
    dismissOverlay: vi.fn(),
    settings: { settingsRoute: null, openSettings: vi.fn(), dismissSettings: vi.fn() },
    compose: {
      composeOpen: false,
      mailtoSeq: 0,
      mailtoPrefill: null,
      openCompose: vi.fn(),
      closeCompose: vi.fn(),
    },
  };
  return {
    home: useHomeModules(routes, vi.fn(), vi.fn(), vi.fn()),
    rail: useRailModules(),
  };
}

beforeEach(() => {
  vi.stubGlobal("desktopBridge", {
    platform: "web",
    on: () => () => {},
    rpc: testPort(async () => {}),
  });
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
  localStorage.setItem(orderKey, JSON.stringify(savedOrder));
  replaceCatalogExtensions([studio()]);
});

afterEach(() => {
  cleanup();
  replaceCatalogExtensions([]);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.removeItem(orderKey);
  go.mockReset();
});

const initialProps = { id: "board", label: "later", item: "task-1" };

it("resumes each workspace independently and ignores callbacks from the one left behind", () => {
  const { result, rerender } = renderHook(useScreen, { initialProps });
  const leave = result.current.home.goInWorkspace;
  rerender({ id: "notes", label: "draft", item: "note-1" });
  leave({ item: "old-board" });
  expect(go).not.toHaveBeenCalled();
  result.current.home.switchMode(board);
  expect(go).toHaveBeenLastCalledWith(
    expect.objectContaining({ mailbox: "__board__", label: "later", messageId: "task-1" }),
  );
  rerender(initialProps);
  act(() => setModuleVisible("notes", false));
  result.current.home.switchMode(notes);
  expect(go).toHaveBeenLastCalledWith(
    expect.objectContaining({ mailbox: "__notes__", label: "draft", messageId: "note-1" }),
  );
  act(() => {
    replaceCatalogExtensions([studio()]);
  });
  result.current.home.switchMode(notes);
  expect(go).toHaveBeenLastCalledWith(
    expect.objectContaining({ mailbox: "__notes__", label: "search", messageId: null }),
  );
});

it("keeps the active hidden workspace available and uses the visible rail order for shortcuts", () => {
  const { result } = renderHook(useScreen, { initialProps: { ...initialProps, id: "notes" } });
  const order = () => result.current.rail.map(({ mode }) => mode);
  act(() => setModuleVisible("notes", false));
  expect(result.current.home.active?.id).toBe("notes");
  expect(order()).toEqual([board, drafts]);
  expect(go).not.toHaveBeenCalled();
  act(() => moveRailModule(result.current.rail, drafts, board, false));
  expect(order()).toEqual([drafts, board]);
  commands.current["mode.jump.1"]();
  expect(go).toHaveBeenLastCalledWith(expect.objectContaining({ mailbox: "__drafts__" }));
  expect(commands.current["mode.jump.3"]()).toBe(false);
  act(() => setModuleVisible("notes", true));
  expect(order()).toEqual([drafts, notes, board]);

  localStorage.setItem(orderKey, JSON.stringify(savedOrder));
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key: orderKey }));
  });
  expect(order()).toEqual(savedOrder);
  commands.current["mode.jump.1"]();
  expect(go).toHaveBeenLastCalledWith(expect.objectContaining({ mailbox: "__board__" }));
});

it("keeps shortcuts in sync if this window cannot save the new rail order", () => {
  const { result } = renderHook(useScreen, { initialProps });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Full");
  });
  act(() => moveRailModule(result.current.rail, notes, board, false));
  expect(result.current.rail[0].mode).toBe(notes);
  commands.current["mode.jump.1"]();
  expect(go).toHaveBeenLastCalledWith(
    expect.objectContaining({ mailbox: "__notes__", label: "search" }),
  );
});
