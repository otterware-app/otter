import { testPort } from "@otter/client/testing";
// @vitest-environment jsdom
import { useState } from "react";
import { act, cleanup, renderHook, render, screen, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { TooltipProvider } from "@otter/ui/components/tooltip";
import { setAccountFlags, setLab } from "@otter/client/flags";
import { setHost } from "@otter/client/host";
import { setModuleVisible } from "@otter/client/modules";
import { placeHref, toSpace } from "@otter/client/places";
import { manifest as accounting } from "@otter/extension-otter-accounting/manifest";
import { manifest as drive } from "@otter/extension-otter-drive/manifest";
import type { ExtensionManifest } from "@otter/contracts/extensions";
import { defineExtension } from "@otterware/sdk";
import { moduleCatalog } from "../modules/catalog";
import {
  isModuleSettingsPaneOn,
  settingsPaneModule,
  useAvailableAppModules,
  useEnabledAppModules,
  useVisibleAppModules,
} from "../modules/registry";
import { ModulesPane } from "../settings/modules-pane";
import { catalogSurfaces } from "./catalog/surfaces";
import { ConnectionExtensionPage } from "./connection-settings";
import {
  agentContribution,
  extensionEnabled,
  featureEnabled,
  replaceCatalogExtensions,
  setExtensionEnabled,
  setFeatureEnabled,
  useDisabledExtensions,
  useDisabledMailFeatures,
  useEnabledExtensions,
  useEnabledMailContributions,
  useAgentExtension,
} from "./registry";
import { useExtensionMessageBody, useExtensionCommands } from "./slots";
import type { UiExtension } from "./types";
import { isWorkspaceSegment, useOpenWorkspace, workspaceOf } from "./workspaces";

const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));
vi.mock("../os-names", () => ({ osNames: { computer: "computer" } }));
const bundled = vi.hoisted(() => [] as UiExtension[]);
vi.mock("./builtins", () => ({ EXTENSIONS: bundled }));

function Empty() {
  return null;
}

function ui(manifest: ExtensionManifest): UiExtension {
  const { contributes } = manifest;
  return {
    manifest,
    modules: contributes.modules?.map(({ id }) => ({
      id,
      Icon: Empty,
      Main: Empty,
      Sidebar: Empty,
      Settings: contributes.settings?.some((setting) => setting.id === id) ? Empty : undefined,
    })),
    messageActions: contributes.messageActions?.map(({ id, title }) => ({
      id,
      label: title,
      Icon: Empty,
      run: vi.fn(),
    })),
    commands: contributes.commands?.map(({ id, title }) => ({
      id,
      title,
      Icon: Empty,
      run: vi.fn(),
    })),
    paletteSearch: contributes.search?.length
      ? { label: manifest.name, search: async () => [] }
      : undefined,
    agent: contributes.agentTypes?.length
      ? { Icon: Empty, Settings: Empty, missing: { headline: "Not connected" } }
      : undefined,
  };
}

const sample: ExtensionManifest = {
  apiVersion: 1,
  id: "example.studio",
  name: "Studio",
  dataUse: "Local",
  description: "Studio tools",
  contributes: {
    modules: [
      { id: "studio-board-2", title: "Board", home: "today" },
      { id: "studio-notes", title: "Notes", home: "all" },
    ],
    settings: [{ id: "studio-board-2", title: "Board" }],
    agentTypes: [{ id: "helper", title: "Helper" }],
    commands: [{ id: "new", title: "New" }],
    messageActions: [{ id: "studio:add", title: "Add" }],
  },
};

function useSnapshot() {
  return {
    enabled: useEnabledExtensions(),
    disabled: useDisabledExtensions(),
    mail: useEnabledMailContributions(),
    commands: useExtensionCommands(),
    disabledFeatures: useDisabledMailFeatures(),
    available: useAvailableAppModules(),
    active: useEnabledAppModules(),
    visible: useVisibleAppModules(),
    agent: useAgentExtension("helper"),
    open: useOpenWorkspace(),
  };
}

beforeEach(() => {
  vi.stubGlobal("desktopBridge", {
    platform: "web",
    rpc: testPort(async () => undefined),
    on: () => () => {},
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
    releaseTrack: () => "dev",
  });
});

afterEach(() => {
  cleanup();
  bundled.length = 0;
  replaceCatalogExtensions([]);
  setAccountFlags(undefined, []);
  vi.unstubAllGlobals();
  navigate.mockClear();
});

it("updates every mounted surface on install, replacement and removal without stale cleanup", () => {
  const { result } = renderHook(useSnapshot);
  const pkg = ui(sample);
  let release = () => {};
  act(() => {
    release = replaceCatalogExtensions([pkg]);
  });
  expect(result.current.agent).toBe(pkg);
  expect(agentContribution("helper")).toBe(pkg.agent);
  expect(result.current.enabled[0]?.commands).toBe(pkg.commands);
  expect(result.current.mail.map((entry) => entry.slots)).toEqual([pkg]);
  expect(result.current.active.map(({ id }) => id)).toEqual(["studio-board-2", "studio-notes"]);
  expect(isModuleSettingsPaneOn("studio-board-2")).toBe(true);
  expect(isModuleSettingsPaneOn("studio-notes")).toBe(false);
  expect(settingsPaneModule("studio-board-2")?.Settings).toBe(Empty);
  const space = toSpace("studio-board-2", isWorkspaceSegment);
  expect(space).toBe("__studio-board-2__");
  expect(workspaceOf(space)?.extensionId).toBe(sample.id);
  expect(placeHref(space, "today", "item")).toBe("/studio-board-2/today/item");
  const open = result.current.open;
  open("studio-board-2");
  expect(navigate).toHaveBeenLastCalledWith({ href: "/studio-board-2/today", replace: false });

  const replacement = ui({
    ...sample,
    name: "Replacement",
    contributes: { ...sample.contributes, agentTypes: undefined },
  });
  let remove = () => {};
  act(() => {
    remove = replaceCatalogExtensions([replacement]);
    release();
  });
  expect(result.current.active[0]?.owner.name).toBe("Replacement");
  expect(result.current.agent).toBeUndefined();
  act(() => remove());
  expect(result.current.active).toHaveLength(0);
  expect(isWorkspaceSegment("studio-board-2")).toBe(false);
  expect(isModuleSettingsPaneOn("studio-board-2")).toBe(false);
  open("studio-board-2");
  expect(navigate).toHaveBeenCalledOnce();
});

it("projects installed modules, settings and connected actions into the live shell", () => {
  const manifest = defineExtension({
    apiVersion: 1,
    id: "example-2.studio",
    name: "Studio",
    description: "Tools for designers",
    dataUse: "This device only",
    platforms: ["web"],
    permissions: ["storage.local", "mail.readSelectedSubject"],
    contributes: {
      connectionProviders: [{ id: "list", title: "List" }],
      modules: [{ id: "board-2", title: "Board" }],
      settings: [{ id: "workspace", title: "Board settings" }],
      messageActions: [{ id: "save", title: "Save subject", action: "create" }],
      commands: [{ id: "find", title: "Find", action: "list" }],
    },
  });
  const session = { owner: "copy", revision: 1 };
  const prompt = vi.fn();
  const active = {
    activation: crypto.randomUUID(),
    version: "1.0.0",
    manifest,
    grants: manifest.permissions,
  };
  const disconnected = catalogSurfaces({ ...active, connections: [] }, () => session, prompt);
  const connected = catalogSurfaces(
    {
      ...active,
      connections: [
        {
          id: "239bdfa4-21e0-4abe-892d-870d56e3a8b7",
          name: "Personal",
          count: 0,
        },
      ],
    },
    () => session,
    prompt,
  );
  const { result } = renderHook(useSnapshot);
  act(() => {
    replaceCatalogExtensions([disconnected]);
  });
  const route = "ext-example-2--studio--board-2";
  expect(result.current.visible.map(({ id }) => id)).toEqual([route]);
  expect(disconnected.manifest.contributes.connectionProviders).toEqual([
    { id: manifest.id, title: "List" },
  ]);
  expect(isModuleSettingsPaneOn(route)).toBe(true);
  expect(result.current.mail).toEqual([]);
  expect(result.current.commands).toEqual([]);
  act(() => {
    setFeatureEnabled(manifest.id, false);
    replaceCatalogExtensions([connected]);
  });
  expect(isWorkspaceSegment(route)).toBe(true);
  result.current.open(route);
  expect(navigate).toHaveBeenLastCalledWith({ href: "/" + route + "/home", replace: false });
  expect(result.current.commands.map(({ id }) => id)).toEqual([manifest.id + ":find"]);
  const action = result.current.mail[0]?.slots.messageActions?.[0];
  expect(action?.id).toBe(manifest.id + ":save");
  const selection = { accountId: "fake", messageId: "message", subject: "Notes" };
  action?.run(selection);
  expect(prompt).toHaveBeenCalledWith(
    expect.objectContaining({ id: manifest.id, contributionId: "save", session, selection }),
  );
  act(() => {
    replaceCatalogExtensions([]);
  });
  expect(result.current.mail).toEqual([]);
  expect(result.current.commands).toEqual([]);
  expect(isWorkspaceSegment(route)).toBe(true);
  expect(workspaceOf(toSpace(route, isWorkspaceSegment))).toBeUndefined();
  expect(isModuleSettingsPaneOn(route)).toBe(false);
});

it("keeps a hidden module addressable, and drops routes and actions on package disable", () => {
  const pkg = ui(drive);
  replaceCatalogExtensions([pkg]);
  const { result } = renderHook(useSnapshot);
  act(() => setModuleVisible("drive", false));
  expect(result.current.visible).toEqual([]);
  expect(result.current.active.map(({ id }) => id)).toEqual(["drive"]);
  expect(result.current.mail.map((entry) => entry.slots)).toEqual([pkg]);
  expect(workspaceOf("__drive__")?.home).toBe("mine");
  expect(isModuleSettingsPaneOn("drive")).toBe(true);

  act(() => setExtensionEnabled(drive.id, false));
  expect(result.current.disabled.has(drive.id)).toBe(true);
  expect(result.current.mail).toEqual([]);
  expect(result.current.active).toEqual([]);
  expect(workspaceOf("__drive__")).toBeUndefined();
  expect(isModuleSettingsPaneOn("drive")).toBe(false);
  act(() => setExtensionEnabled(drive.id, true));
  expect(result.current.active).toHaveLength(1);
  expect(result.current.visible).toEqual([]);
});

it("requires both opt-in and the Accounting Lab, including direct routes", () => {
  replaceCatalogExtensions([ui(accounting)]);
  const { result } = renderHook(useSnapshot);
  expect(result.current.available).toEqual([]);
  act(() => setLab("modules:accounting", true));
  expect(result.current.available).toHaveLength(1);
  expect(result.current.active).toEqual([]);
  expect(extensionEnabled(accounting.id)).toBe(false);
  act(() => setModuleVisible("accounting", true));
  expect(result.current.visible).toHaveLength(1);
  expect(workspaceOf("__accounting__")?.extensionId).toBe(accounting.id);
  expect(extensionEnabled(accounting.id)).toBe(true);
  act(() => setLab("modules:accounting", false));
  expect(workspaceOf("__accounting__")).toBeUndefined();
  expect(result.current.enabled).toEqual([]);
  act(() => setLab("modules:accounting", true));
  act(() => setModuleVisible("accounting", false));
  expect(result.current.active).toEqual([]);
  expect(result.current.mail).toEqual([]);
});

it("keeps local features independent of package actions, agents and availability checks", () => {
  const pkg = {
    ...ui({ ...sample, entitlement: "tools" }),
    mailFeatures: [
      { id: "codes", name: "Codes", description: "Copy a code" },
      { id: "invites", name: "Invites", description: "Accept invitations" },
    ],
  };
  const unsupported = ui({ ...drive, platforms: ["linux"] });
  replaceCatalogExtensions([pkg, unsupported]);
  const { result } = renderHook(useSnapshot);
  const items = () => result.current.mail.map(({ id }) => id);
  expect(result.current.enabled).toEqual([]);
  act(() => setAccountFlags(undefined, ["tools"]));
  expect(items()).toEqual([sample.id, "codes", "invites"]);
  act(() => setFeatureEnabled("codes", false));
  expect(featureEnabled("codes")).toBe(false);
  expect(result.current.disabledFeatures.has("codes")).toBe(true);
  expect(items()).toEqual([sample.id, "invites"]);
  expect(result.current.enabled).toEqual([pkg]);
  act(() => {
    setFeatureEnabled("invites", false);
    setFeatureEnabled(sample.id, false);
  });
  expect(items()).toEqual([sample.id]);
  expect(result.current.mail[0]?.slots.messageActions).toBe(pkg.messageActions);
  expect(result.current.commands).toEqual(pkg.commands);
  expect(result.current.agent).toBe(pkg);
  act(() => setFeatureEnabled("codes", true));
  expect(items()).toEqual([sample.id, "codes"]);
  act(() => setAccountFlags(undefined, []));
  expect(result.current.enabled).toEqual([]);
  expect(featureEnabled("codes")).toBe(false);
  expect(result.current.mail).toEqual([]);
});

it("keeps bundled hooks mounted and ordered but ignores disabled output", () => {
  const calls: string[] = [];
  function feature(id: string) {
    return {
      id,
      name: id,
      description: id,
      useMessageBody({ enabled }: { enabled: boolean }) {
        const [name] = useState(id);
        calls.push(name + ":" + enabled);
        return { bodyText: name, hiddenAttachmentIds: [name] };
      },
    };
  }
  bundled.push({
    manifest: {
      ...sample,
      id: "mail-kit",
      contributes: {
        messageBodies: [
          { id: "one", title: "One" },
          { id: "two", title: "Two" },
        ],
      },
    },
    mailFeatures: [feature("one"), feature("two")],
  });
  replaceCatalogExtensions([]);
  const { result } = renderHook(() => useExtensionMessageBody("fixture", undefined));
  expect(result.current.bodyText).toBe("two");
  expect(result.current.hiddenAttachmentIds).toEqual(new Set(["one", "two"]));
  act(() => setFeatureEnabled("two", false));
  expect(result.current.bodyText).toBe("one");
  expect(result.current.hiddenAttachmentIds).toEqual(new Set(["one"]));
  act(() => {
    replaceCatalogExtensions([ui(sample)]);
  });
  expect(calls.slice(-2)).toEqual(["one:true", "two:false"]);
  act(() => setExtensionEnabled("mail-kit", false));
  expect(calls.slice(-2)).toEqual(["one:false", "two:false"]);
  expect(result.current.hiddenAttachmentIds.size).toBe(0);
  expect(result.current.bodyText).toBeNull();
  act(() => {
    replaceCatalogExtensions([]);
    setExtensionEnabled("mail-kit", true);
  });
  expect(calls.slice(-2)).toEqual(["one:true", "two:false"]);
  expect(result.current.bodyText).toBe("one");
});

it("rejects malformed or conflicting registrations before replacing the current catalog", () => {
  const pkg = ui(sample);
  replaceCatalogExtensions([pkg]);
  expect(() => replaceCatalogExtensions([pkg, pkg])).toThrow("Duplicate extension");
  expect(() => replaceCatalogExtensions([pkg, ui({ ...sample, id: "someone.else" })])).toThrow(
    "Duplicate module",
  );
  expect(() => replaceCatalogExtensions([{ manifest: sample }])).toThrow("without a view");
  const feature = { id: "codes", name: "Codes", description: "Copy a code" };
  expect(() => replaceCatalogExtensions([{ ...pkg, mailFeatures: [feature, feature] }])).toThrow(
    "Duplicate mail feature",
  );
  expect(() => replaceCatalogExtensions([{ ...pkg, commands: [] }])).toThrow("missing commands");
  expect(() => replaceCatalogExtensions([{ ...pkg, messageActions: [] }])).toThrow(
    "missing messageActions",
  );
  expect(() =>
    replaceCatalogExtensions([
      {
        ...pkg,
        messageActions: [
          ...pkg.messageActions!,
          { id: "extra", label: "Extra", Icon: Empty, run: vi.fn() },
        ],
      },
    ]),
  ).toThrow("undeclared");
  expect(() => replaceCatalogExtensions([{ ...pkg, agent: undefined }])).toThrow(
    "mismatched agent",
  );
  expect(() =>
    replaceCatalogExtensions([
      { ...pkg, paletteSearch: { label: "Extra", search: async () => [] } },
    ]),
  ).toThrow("mismatched search");
  expect(() =>
    replaceCatalogExtensions([
      { ...pkg, modules: pkg.modules?.map((entry) => ({ ...entry, Settings: undefined })) },
    ]),
  ).toThrow("mismatched settings");
  expect(() =>
    replaceCatalogExtensions([
      { ...pkg, mailFeatures: [{ ...feature, useMessageBody: () => ({}) }] },
    ]),
  ).toThrow("bundled");
  expect(() =>
    replaceCatalogExtensions([
      ui({
        ...sample,
        contributes: { settings: [{ id: "nowhere", title: "Missing" }] },
      }),
    ]),
  ).toThrow("missing settings");
  expect(() =>
    replaceCatalogExtensions([
      {
        ...pkg,
        manifest: {
          ...sample,
          contributes: {
            ...sample.contributes,
            commands: [
              { id: "new", title: "New" },
              { id: "new", title: "Again" },
            ],
          },
        },
      },
    ]),
  ).toThrow("duplicate commands");
  expect(() =>
    moduleCatalog([
      {
        ...pkg,
        modules: pkg.modules?.map((entry) => ({ ...entry, acceptsLocation: () => false })),
      },
    ]),
  ).toThrow("invalid home");
  const extra = { id: "extra", Icon: Empty, Sidebar: Empty, Main: Empty };
  expect(() => moduleCatalog([{ ...pkg, modules: [...pkg.modules!, extra] }])).toThrow(
    "undeclared",
  );
  expect(() =>
    replaceCatalogExtensions([{ ...pkg, modules: [{ ...extra, mode: "mail" }] }]),
  ).toThrow("workspace navigation");
  expect(workspaceOf("__studio-board-2__")?.extensionId).toBe(sample.id);
});

it("requires a real destination for every advertised pane in a mixed package", () => {
  const pkg = ui(sample);
  const claims = (settings: string[]): UiExtension => ({
    ...pkg,
    manifest: {
      ...sample,
      contributes: {
        ...sample.contributes,
        connectionProviders: [{ id: "studio", title: "Studio" }],
        settings: settings.map((id) => ({ id, title: id })),
      },
    },
  });
  const board = "studio-board-2";
  expect(() => replaceCatalogExtensions([claims([board, "accounts"])])).toThrow(
    "missing settings handlers for accounts",
  );
  expect(() => replaceCatalogExtensions([claims([board, "mail"])])).toThrow(
    "missing settings handlers for mail",
  );
  expect(() => replaceCatalogExtensions([claims([board, board])])).toThrow("duplicate settings");
  expect(() => replaceCatalogExtensions([claims([board, "agents"])])).not.toThrow();
  const accounts = {
    ...claims([board, "agents", "accounts"]),
    connection: { provides: "Boards", Settings: Empty },
  };
  replaceCatalogExtensions([accounts]);
  expect(agentContribution("helper")).toBe(pkg.agent);
  expect(settingsPaneModule(board)?.Settings).toBe(Empty);
  const conflict = ui({
    ...sample,
    id: "another",
    contributes: { connectionProviders: [{ id: "studio", title: "Other" }] },
  });
  expect(() => replaceCatalogExtensions([accounts, conflict])).toThrow(
    "Duplicate connection provider",
  );
  expect(() =>
    replaceCatalogExtensions([
      ui({
        ...sample,
        contributes: { modules: [{ id: "general", title: "General", home: "home" }] },
      }),
    ]),
  ).toThrow("Reserved module route");
});

it("keeps an Accounts switch usable while its module, actions and agent are turned off", () => {
  const mixed: ExtensionManifest = {
    ...sample,
    id: "studio-tools",
    contributes: {
      ...sample.contributes,
      connectionProviders: [{ id: "studio", title: "Studio" }],
      settings: [
        ...sample.contributes.settings!,
        { id: "agents", title: "Studio agent" },
        { id: "accounts", title: "Studio account" },
      ],
    },
  };
  replaceCatalogExtensions([
    {
      ...ui(mixed),
      connection: { provides: "Boards", Settings: () => <div>Manage connection</div> },
    },
  ]);
  const { result } = renderHook(useSnapshot);
  render(<ConnectionExtensionPage id={mixed.id} />);
  expect(screen.getByText("Manage connection")).toBeTruthy();
  expect(result.current.agent).toBeDefined();
  fireEvent.click(screen.getByRole("switch", { name: "Turn off Studio" }));
  expect(result.current.active).toEqual([]);
  expect(result.current.agent).toBeUndefined();
  expect(result.current.commands).toEqual([]);
  fireEvent.click(screen.getByRole("switch", { name: "Turn on Studio" }));
  expect(result.current.agent).toBeDefined();
  expect(result.current.commands).toHaveLength(1);
  expect(result.current.active).toHaveLength(2);
});

it("lets users hide a workspace and keep visiting its settings while retaining a rail destination", () => {
  replaceCatalogExtensions([ui(drive), ui(sample)]);
  render(
    <TooltipProvider>
      <ModulesPane />
    </TooltipProvider>,
  );
  const toggle = (name: string) => screen.getByRole("switch", { name });
  fireEvent.click(toggle("Hide Drive"));
  expect(toggle("Show Drive").getAttribute("aria-checked")).toBe("false");
  fireEvent.click(screen.getByRole("button", { name: "Drive settings" }));
  expect(navigate).toHaveBeenCalledWith({ to: "/settings/$pane", params: { pane: "drive" } });
  fireEvent.click(toggle("Hide Board"));
  fireEvent.click(toggle("Hide Notes"));
  expect(toggle("Hide Notes").getAttribute("aria-checked")).toBe("true");
  act(() => setExtensionEnabled(drive.id, false));
  expect(screen.queryByRole("button", { name: "Drive settings" })).toBeNull();
});
