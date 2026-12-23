import { testPort } from "@otter/client/testing";
// @vitest-environment jsdom
import * as S from "effect/Schema";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { setHost } from "@otter/client/host";
import { setModuleVisible } from "../../modules/installed-preferences";
import { toast } from "@otter/ui/components/toast";
import type { OtterAccountState } from "@otter/contracts";
import { defineExtension, type ExtensionRelease } from "@otterware/sdk";
import {
  catalogRequest,
  installedExtension,
  type CatalogEntry,
  type CatalogMatch,
  type CatalogSnapshot,
  type CatalogResult,
} from "@otterware/sdk/host";
import { extensionState, useExtensionState } from "../registry";
import { CatalogHost, catalogHost } from "./host";
import { CatalogSettings, RetiredModuleSettings } from "./settings";

const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));
vi.mock("../builtins", () => ({ EXTENSIONS: [] }));
vi.mock("../../os-names", () => ({ osNames: { computer: "computer" } }));

const id = "studio.notes";
const first: ExtensionRelease = {
  version: "1.0.0",
  sha256: "a".repeat(64),
  otter: defineExtension({
    apiVersion: 1,
    id,
    name: "Studio Notes",
    description: "Keep meeting notes in lists.",
    dataUse: "Stores notes locally. Saves only subjects you confirm.",
    platforms: ["web"],
    permissions: ["storage.local", "mail.readSelectedSubject"],
    contributes: {
      connectionProviders: [{ id: "notebook", title: "Notebook" }],
      modules: [{ id: "notes", title: "Notes" }],
      settings: [{ id: "notebooks", title: "Notebooks" }],
      commands: [
        { id: "add", title: "Add note", action: "create" },
        { id: "search", title: "Find notes", action: "list" },
      ],
      messageActions: [{ id: "save-subject", title: "Save subject", action: "create" }],
    },
  }),
};
const update: ExtensionRelease = {
  version: "1.1.0",
  sha256: "b".repeat(64),
  otter: defineExtension({
    ...first.otter,
    permissions: [...first.otter.permissions, "agent.read"],
    contributes: {
      ...first.otter.contributes,
      tools: [{ id: "read", title: "Find notes", action: "list" }],
    },
  }),
};
const connection = { id: crypto.randomUUID(), name: "Work", count: 1 };
const installed = S.decodeUnknownSync(installedExtension)({
  release: first,
  enabled: true,
  grants: first.otter.permissions,
  connections: [connection],
  previous: null,
});
const selection = { accountId: "mailbox", messageId: "message", subject: "Team lunch" };
const match: CatalogMatch = {
  connectionId: connection.id,
  record: {
    id: crypto.randomUUID(),
    title: "Morning meeting",
    createdAt: 1700000000000,
    completed: false,
  },
};
const snapshot = (
  entry: Partial<CatalogEntry> = {},
  revision = 1,
  owner = "copy-a",
): CatalogSnapshot => ({
  owner,
  revision,
  developerMode: false,
  entries: [
    {
      id,
      activation: entry.installed === null ? undefined : crypto.randomUUID(),
      installed,
      latest: first,
      source: "directory",
      ...entry,
    },
  ],
});
function account(owner: string): OtterAccountState {
  return {
    accountDataId: owner,
    user: { id: owner, email: owner + "@example.test", name: null, picture: null },
    realtime: "live",
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const active = () => extensionState().enabled[0];
function Workspace() {
  const Main = useExtensionState().enabledModules[0]?.workspace?.Main;
  return Main ? (
    <Main location="home" item={null} go={() => {}} titleLeading={null} titleTrailing={null} />
  ) : null;
}

function setup() {
  const initial = snapshot();
  const client = new QueryClient();
  const events = new Map<string, Set<(data: unknown) => void>>();
  const list = vi.fn(async ({ owner }: { owner: string }) => ({ ...initial, owner }));
  const search = vi.fn(async () => [match]);
  const change = vi.fn<(request: typeof catalogRequest.change.Type) => Promise<CatalogSnapshot>>();
  const action = vi.fn<(request: typeof catalogRequest.invoke.Type) => Promise<CatalogResult>>();
  const invoke = vi.fn(async (channel: string, params: unknown) => {
    switch (channel) {
      case "otter:getState":
        return account(initial.owner);
      case "catalog:list":
        return list(S.decodeUnknownSync(catalogRequest.list)(params));
      case "catalog:search":
        S.decodeUnknownSync(catalogRequest.search)(params);
        return search();
      case "catalog:change":
        return change(S.decodeUnknownSync(catalogRequest.change)(params));
      case "catalog:invoke":
        return action(S.decodeUnknownSync(catalogRequest.invoke)(params));
      default:
        throw new Error("Unexpected request " + channel);
    }
  });
  vi.stubGlobal("desktopBridge", {
    platform: "web",
    rpc: testPort(invoke),
    on(name: string, listener: (data: unknown) => void) {
      const current = events.get(name) ?? new Set();
      events.set(name, current);
      current.add(listener);
      return () => current.delete(listener);
    },
  });
  const emit = (channel: string, data: unknown) =>
    act(() => {
      for (const update of events.get(channel) ?? []) update(data);
    });
  const host = catalogHost(client, true);
  function mount({ onSelect = vi.fn(), workspace = false } = {}) {
    function Settings() {
      const [item, setItem] = useState<string>();
      return (
        <CatalogSettings
          item={item}
          onSelect={(next) => {
            onSelect(next);
            setItem(next);
          }}
        />
      );
    }
    return render(
      <QueryClientProvider client={client}>
        <CatalogHost waitForRoute>{workspace ? <Workspace /> : <Settings />}</CatalogHost>
      </QueryClientProvider>,
    );
  }
  return { client, host, emit, invoke, list, search, change, action, mount };
}

let app: ReturnType<typeof setup>;
beforeEach(() => {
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
  app = setup();
});
afterEach(() => {
  cleanup();
  app.host.stop();
  app.client.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function addOtherNotes(initial: CatalogSnapshot): CatalogSnapshot {
  const release = {
    ...first,
    otter: { ...first.otter, id: "another.notes", name: "Other Notes" },
  };
  const other = {
    ...installed,
    release,
    connections: [{ id: crypto.randomUUID(), name: "Books", count: 0 }],
  };
  const added = snapshot({ id: release.otter.id, installed: other, latest: release });
  return {
    ...initial,
    revision: initial.revision + 1,
    entries: [...initial.entries, ...added.entries],
  };
}

it("preserves a workspace draft while another window installs a different extension", async () => {
  const { mount, list, emit, action } = app;
  const before = snapshot();
  list.mockResolvedValueOnce(before);
  action.mockResolvedValue({ revision: 1, records: [match.record] });
  mount({ workspace: true });
  await screen.findByText(match.record.title);
  const input = screen.getByLabelText<HTMLInputElement>("New item");
  fireEvent.change(input, { target: { value: "Draft proposal" } });
  list.mockResolvedValueOnce(addOtherNotes(before));
  emit("catalog:changed", { owner: before.owner });
  await waitFor(() => expect(extensionState().enabledModules).toHaveLength(2));
  expect(screen.getByLabelText("New item")).toBe(input);
  expect(input.value).toBe("Draft proposal");
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  await waitFor(() =>
    expect(action).toHaveBeenLastCalledWith(
      expect.objectContaining({
        revision: 2,
        invocation: expect.objectContaining({ id, title: "Draft proposal" }),
      }),
    ),
  );
});

it("keeps a command draft across unrelated updates and never carries it into a new command", async () => {
  const { mount, list, emit } = app;
  const before = snapshot();
  list.mockResolvedValueOnce(before);
  mount();
  await screen.findByRole("button", { name: "Manage Studio Notes" });
  act(() => active()!.commands![0].run());
  const title = await screen.findByLabelText<HTMLInputElement>("Item title");
  fireEvent.change(title, { target: { value: "Studio draft" } });
  list.mockResolvedValueOnce(addOtherNotes(before));
  emit("catalog:changed", { owner: before.owner });
  await waitFor(() => expect(extensionState().enabledModules).toHaveLength(2));
  expect(screen.getByLabelText("Item title")).toBe(title);
  expect(title.value).toBe("Studio draft");
  act(() => extensionState().enabled[1]!.commands![0].run());
  await screen.findByText("Other Notes · another.notes");
  expect(screen.getByText("Books")).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>("Item title").value).toBe("");
});

it("performs local reads, writes and removal refreshes without a network connection", async () => {
  const { mount, list, emit, action } = app;
  const before = snapshot();
  list.mockResolvedValueOnce(before);
  action.mockResolvedValue({ revision: 1, records: [match.record] });
  mount({ workspace: true });
  await screen.findByText(match.record.title);
  act(() => window.dispatchEvent(new Event("offline")));
  try {
    const updated = { ...before, revision: 2 };
    list.mockResolvedValueOnce(updated);
    emit("catalog:changed", { owner: before.owner });
    await waitFor(() => expect(action).toHaveBeenCalledTimes(2));
    fireEvent.change(screen.getByLabelText("New item"), { target: { value: "Local" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() =>
      expect(action).toHaveBeenLastCalledWith(
        expect.objectContaining({
          revision: 2,
          invocation: expect.objectContaining({ action: "create", title: "Local" }),
        }),
      ),
    );
    list.mockResolvedValueOnce(snapshot({ installed: null }, 3));
    emit("catalog:changed", { owner: before.owner });
    await waitFor(() => expect(screen.queryByText(match.record.title)).toBeNull());
  } finally {
    act(() => window.dispatchEvent(new Event("online")));
  }
});

it("retires open prompts, palette entries and delayed search results when the activation changes at the same revision", async () => {
  const { client, host, search } = app;
  expect(host.view().ready).toBe(false);
  host.sync(snapshot());
  expect(host.view().ready).toBe(true);
  const old = active()!;
  const [result] = await old.paletteSearch!.search("  meeting   ");
  expect(result).toMatchObject({ title: match.record.title, description: "Work" });
  expect(app.invoke).toHaveBeenLastCalledWith("catalog:search", {
    owner: "copy-a",
    revision: 1,
    id,
    contributionId: "search",
    query: "meeting",
  });
  const key = ["palette-search", id, "meeting"];
  client.setQueryData(key, [result]);
  const delayed = deferred<CatalogMatch[]>();
  search.mockReturnValueOnce(delayed.promise);
  const pending = old.paletteSearch!.search("lunch");
  old.messageActions![0].run(selection);
  expect(host.view().prompt).toMatchObject({
    selection,
    session: { owner: "copy-a", revision: 1 },
  });
  host.sync(snapshot());
  expect(active()).not.toBe(old);
  expect(host.view().prompt).toBeNull();
  expect(client.getQueryData(key)).toBeUndefined();
  delayed.resolve([match]);
  await expect(pending).resolves.toEqual([]);
  result.run();
  old.commands![0].run();
  old.messageActions![0].run(selection);
  expect(host.view().prompt).toBeNull();
  active()!.commands![0].run();
  expect(host.view().prompt).toMatchObject({ action: "create", id });
});

it("retains a mounted list on count changes, but invalidates old results, prompts and retired callbacks", async () => {
  const { host } = app;
  const activation = crypto.randomUUID();
  host.sync(snapshot({ activation }));
  const entry = active()!;
  const [result] = await entry.paletteSearch!.search("meeting");
  result.run();
  expect(host.view().prompt).toMatchObject({ query: "meeting", connectionId: connection.id });
  host.sync(
    snapshot(
      { activation, installed: { ...installed, connections: [{ ...connection, count: 2 }] } },
      2,
    ),
  );
  expect(active()).toBe(entry);
  result.run();
  expect(host.view().prompt).toBeNull();
  entry.commands![0].run();
  expect(host.view().prompt?.session.revision).toBe(2);
  host.sync(undefined);
  host.sync(snapshot({ activation }));
  entry.commands![0].run();
  expect(host.view().prompt).toBeNull();
});

it("removes revoked actions without disabling the connected workspace, then retires every surface on lost storage, pause, or withdrawal", () => {
  const { host } = app;
  host.sync(snapshot());
  const previous = active()!;
  host.sync(snapshot({ installed: { ...installed, grants: ["storage.local"] } }, 2));
  expect(active()?.messageActions).toBeUndefined();
  expect(active()?.commands).toHaveLength(2);
  expect(extensionState().enabledModules).toHaveLength(1);
  previous.messageActions![0].run(selection);
  expect(host.view().prompt).toBeNull();
  for (const disabled of [
    snapshot({ installed: { ...installed, grants: [] } }),
    snapshot({ installed: { ...installed, enabled: false } }),
    snapshot({ blocked: "Withdrawn" }),
    snapshot({ installed: null }),
  ]) {
    host.sync(snapshot());
    active()!.commands![0].run();
    host.sync(disabled);
    expect(host.view().prompt).toBeNull();
    expect(active()).toBeUndefined();
    expect(extensionState().enabledModules).toHaveLength(0);
  }
});

it("retries a failed account read and prioritizes a new owner event over the delayed retry", async () => {
  const { mount, list, invoke, emit } = app;
  const retry = deferred<OtterAccountState>();
  invoke.mockRejectedValueOnce(new Error("Account unavailable")).mockReturnValueOnce(retry.promise);
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  await screen.findByText("Loading extensions…");
  expect(list).not.toHaveBeenCalled();
  expect(active()).toBeUndefined();
  emit("otter:state", account("copy-b"));
  await screen.findByRole("button", { name: "Manage Studio Notes" });
  await act(async () => {
    retry.resolve(account("copy-a"));
    await retry.promise;
  });
  expect(list).toHaveBeenCalledExactlyOnceWith({ owner: "copy-b" });
  expect(active()?.manifest.id).toBe(id);
});

it("forgets A on expiry and keeps A's callbacks retired after reconnect, switching to B and signing out", async () => {
  const { mount, list, emit } = app;
  mount();
  await screen.findByRole("button", { name: "Manage Studio Notes" });
  const old = active()!;
  act(() => old.messageActions![0].run(selection));
  await screen.findByText(selection.subject);
  emit("otter:state", { accountDataId: "copy-a", user: null, realtime: "off" });
  expect(active()).toBeUndefined();
  expect(screen.queryByText(selection.subject)).toBeNull();
  await screen.findByText("Sign in to your Otter account to add extensions.");
  emit("otter:state", account("copy-a"));
  await waitFor(() => expect(active()).toBeDefined());
  const resumed = active()!;
  expect(resumed).not.toBe(old);
  emit("otter:state", account("copy-b"));
  await waitFor(() => expect(list).toHaveBeenLastCalledWith({ owner: "copy-b" }));
  await waitFor(() => expect(active()).toBeDefined());
  const reads = list.mock.calls.length;
  emit("catalog:changed", { owner: "copy-a" });
  expect(list).toHaveBeenCalledTimes(reads);
  act(() => {
    old.commands![0].run();
    resumed.messageActions![0].run(selection);
  });
  expect(screen.queryByRole("dialog")).toBeNull();
  act(() => active()!.commands![0].run());
  await screen.findByRole("dialog", { name: "Add note" });
  emit("otter:state", { user: null, realtime: "off" });
  expect(active()).toBeUndefined();
  expect(screen.queryByRole("dialog")).toBeNull();
});

async function openInstall() {
  fireEvent.click(await screen.findByRole("button", { name: "Install" }));
  return within(await screen.findByRole("dialog", { name: "Install Studio Notes?" }));
}

it("requires explicit access on install, never preapproves an expanded grant, and narrows access on rollback", async () => {
  const { mount, change } = app;
  app.list.mockResolvedValueOnce(snapshot({ installed: null }));
  const fresh = { ...installed, connections: [] };
  const upgraded = { ...fresh, release: update, previous: first, grants: update.otter.permissions };
  change
    .mockResolvedValueOnce(snapshot({ installed: fresh, latest: update }, 2))
    .mockResolvedValueOnce(snapshot({ installed: upgraded, latest: update }, 3))
    .mockResolvedValueOnce(
      snapshot({ installed: { ...fresh, previous: update }, latest: update }, 4),
    );
  const expectApproval = (op: string, revision: number, release: ExtensionRelease) => {
    expect(change).toHaveBeenLastCalledWith({
      owner: "copy-a",
      revision,
      change: {
        op,
        id,
        sha256: release.sha256,
        grants: release.otter.permissions,
      },
    });
  };
  mount();
  const install = await openInstall();
  const confirm = install.getByRole("button", { name: "Install" });
  expect(confirm.hasAttribute("disabled")).toBe(true);
  const [storage, mail] = install.getAllByRole("checkbox");
  expect(storage.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(storage);
  fireEvent.click(mail);
  fireEvent.click(confirm);
  await screen.findByRole("button", { name: "Review update" });
  expectApproval("install", 1, first);
  fireEvent.click(screen.getByRole("button", { name: "Review update" }));
  const upgrade = within(await screen.findByRole("dialog", { name: "Update Studio Notes?" }));
  const grants = upgrade.getAllByRole("checkbox");
  expect(grants.map((box) => box.getAttribute("aria-checked"))).toEqual(["true", "true", "false"]);
  expect(upgrade.getByText("New")).toBeTruthy();
  fireEvent.click(grants[2]);
  fireEvent.click(grants[0]);
  expect(grants.map((box) => box.getAttribute("aria-checked"))).toEqual([
    "false",
    "false",
    "false",
  ]);
  expect(upgrade.getByRole("button", { name: "Update" }).hasAttribute("disabled")).toBe(true);
  for (const grant of grants) fireEvent.click(grant);
  fireEvent.click(upgrade.getByRole("button", { name: "Update" }));
  fireEvent.click(await screen.findByRole("button", { name: "Roll back" }));
  expectApproval("update", 2, update);
  const rollback = within(await screen.findByRole("dialog", { name: "Roll back Studio Notes?" }));
  expect(rollback.getAllByRole("checkbox")).toHaveLength(2);
  fireEvent.click(rollback.getByRole("button", { name: "Roll back" }));
  await waitFor(() => expectApproval("rollback", 3, first));
});

it.each(["success", "error"])(
  "ignores an install %s after switching to another account",
  async (outcome) => {
    const { mount, list, change, emit } = app;
    const delayed = deferred<void>();
    const error = vi.spyOn(toast, "error");
    list.mockResolvedValueOnce(snapshot({ installed: null }));
    change.mockImplementationOnce(async () => {
      await delayed.promise;
      if (outcome === "error") throw new Error("Cannot install for copy-a.");
      return snapshot({}, 2);
    });
    const onSelect = vi.fn();
    mount({ onSelect });
    const install = await openInstall();
    fireEvent.click(install.getAllByRole("checkbox")[0]);
    fireEvent.click(install.getByRole("button", { name: "Install" }));
    await waitFor(() => expect(change).toHaveBeenCalledOnce());
    emit("otter:state", account("copy-b"));
    await screen.findByRole("button", { name: "Manage Studio Notes" });
    await act(async () => {
      delayed.resolve();
      await delayed.promise;
    });
    expect(error).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Manage Studio Notes" })).not.toBeNull();
  },
);

it("keeps a late directory read from reversing a more recent permission revocation", async () => {
  const { mount, client, list, change, emit } = app;
  const delayed = deferred<CatalogSnapshot>();
  const previous = snapshot();
  list.mockResolvedValueOnce(previous).mockReturnValueOnce(delayed.promise);
  change.mockResolvedValueOnce(snapshot({ installed: { ...installed, grants: [] } }, 2));
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Manage Studio Notes" }));
  emit("catalog:changed", { owner: "copy-a" });
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  fireEvent.click(screen.getByRole("switch", { name: "Keep its own lists on this device" }));
  await waitFor(() => expect(active()).toBeUndefined());
  expect(change).toHaveBeenCalledWith({
    owner: "copy-a",
    revision: 1,
    change: { op: "grants", id, grants: [] },
  });
  await act(async () => {
    delayed.resolve(previous);
    await delayed.promise;
  });
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(client.getQueryData(["catalog", "copy-a"])).toMatchObject({ revision: 2 });
  expect(active()).toBeUndefined();
});

it("does not display cached records from a replaced activation at the same revision", async () => {
  const { mount, list, action, emit } = app;
  const replacement = deferred<CatalogResult>();
  action
    .mockResolvedValueOnce({ revision: 1, records: [match.record] })
    .mockReturnValueOnce(replacement.promise);
  mount({ workspace: true });
  await screen.findByText(match.record.title);
  const before = active();
  list.mockResolvedValueOnce(snapshot());
  emit("catalog:changed", { owner: "copy-a" });
  await waitFor(() => expect(active()).not.toBe(before));
  await waitFor(() => expect(action).toHaveBeenCalledTimes(2));
  expect(screen.queryByText(match.record.title)).toBeNull();
  replacement.resolve({ revision: 1, records: [] });
  await screen.findByText("No items yet");
});

async function confirmSubject() {
  await screen.findByRole("button", { name: "Manage Studio Notes" });
  act(() => active()!.messageActions![0].run(selection));
  const dialog = within(await screen.findByRole("dialog", { name: "Save subject" }));
  expect(dialog.getByText(selection.subject)).toBeTruthy();
  expect(app.action).not.toHaveBeenCalled();
  const confirm = dialog.getByRole("button", { name: "Add" });
  fireEvent.click(confirm);
  return confirm;
}

const changedSubject = "The subject changed. Review the message and try again.";

it("sends only an explicitly confirmed selection and lets the current owner retry an error", async () => {
  const { mount, action } = app;
  const error = vi.spyOn(toast, "error");
  const success = vi.spyOn(toast, "success");
  action
    .mockRejectedValueOnce(new Error(changedSubject))
    .mockResolvedValueOnce({ revision: 2, records: [] });
  mount();
  const confirm = await confirmSubject();
  await waitFor(() => expect(error).toHaveBeenCalledWith(changedSubject));
  expect(action).toHaveBeenCalledWith({
    owner: "copy-a",
    revision: 1,
    invocation: {
      id,
      connectionId: connection.id,
      contributionId: "save-subject",
      surface: "message",
      action: "create",
      selection,
      confirmed: true,
    },
  });
  await waitFor(() => expect(confirm.hasAttribute("disabled")).toBe(false));
  fireEvent.click(confirm);
  await waitFor(() => expect(success).toHaveBeenCalledWith("Added to Work"));
  expect(action).toHaveBeenCalledTimes(2);
});

it.each(["success", "error"] as const)(
  "keeps a delayed subject copy %s in the original account",
  async (outcome) => {
    const { mount, action, emit, list } = app;
    const delayed = deferred<void>();
    const announce = vi.spyOn(toast, outcome);
    action.mockImplementationOnce(async () => {
      await delayed.promise;
      if (outcome === "error") throw new Error(changedSubject);
      return { revision: 2, records: [] };
    });
    mount();
    await confirmSubject();
    await waitFor(() => expect(action).toHaveBeenCalledOnce());
    list.mockResolvedValueOnce(snapshot({ installed: null }, 1, "copy-b"));
    emit("otter:state", account("copy-b"));
    await screen.findByRole("button", { name: "Install" });
    await act(async () => {
      delayed.resolve();
      await delayed.promise;
    });
    expect(announce).not.toHaveBeenCalled();
  },
);

it.each([true, false])(
  "leaves a retired settings route with installation present = %s",
  async (present) => {
    app.list.mockResolvedValueOnce(
      snapshot({ installed: present ? { ...installed, enabled: false } : null }),
    );
    render(
      <QueryClientProvider client={app.client}>
        <CatalogHost waitForRoute>
          <RetiredModuleSettings pane="ext-studio--notes--notes" />
        </CatalogHost>
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(navigate).toHaveBeenLastCalledWith({
        to: present ? "/settings/$pane/$item" : "/settings/$pane",
        params: present ? { pane: "extensions", item: id } : { pane: "extensions" },
        replace: true,
      }),
    );
  },
);

it("offers removal of an unavailable installation without activating or deleting it on load", async () => {
  const { list, mount, change } = app;
  list.mockResolvedValueOnce({ ...snapshot(), unavailable: [{ id: "studio.old", count: 3 }] });
  change.mockResolvedValueOnce(snapshot({}, 2));
  mount();
  fireEvent.click(await screen.findByText("Unavailable installations (1)"));
  expect(screen.getByText("studio.old")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Manage Studio Notes" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  const dialog = await screen.findByRole("dialog", { name: "Remove studio.old?" });
  expect(dialog.textContent).toContain("3 items");
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove and delete data" }));
  await waitFor(() =>
    expect(change).toHaveBeenCalledWith({
      owner: "copy-a",
      revision: 1,
      change: { op: "uninstall", id: "studio.old" },
    }),
  );
  await waitFor(() => expect(screen.queryByText("studio.old")).toBeNull());
});

it("offers updates separately, including for a turned-off installation", async () => {
  const { list, mount, change } = app;
  list.mockResolvedValueOnce(
    snapshot({ latest: update, installed: { ...installed, enabled: false } }),
  );
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Updates" }));
  expect(screen.getByText("Update available")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Manage Studio Notes" }));
  expect(screen.getByText("Turned off")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Review update" }));
  await screen.findByRole("dialog", { name: "Update Studio Notes?" });
  expect(change).not.toHaveBeenCalled();
});

it("closes a pending permission review when a release is withdrawn at the same revision", async () => {
  const { mount, list, emit } = app;
  list
    .mockResolvedValueOnce(snapshot({ latest: update }))
    .mockResolvedValueOnce(snapshot({ blocked: "Release withdrawn" }));
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Manage Studio Notes" }));
  fireEvent.click(await screen.findByRole("button", { name: "Review update" }));
  await screen.findByRole("dialog", { name: "Update Studio Notes?" });
  emit("catalog:changed", { owner: "copy-a" });
  await screen.findByText("Release withdrawn");
  expect(screen.queryByRole("dialog")).toBeNull();
});

function capabilityStatus(group: string, label: string) {
  const section = screen.getByRole("heading", { name: "What it adds" }).closest("section")!;
  const row = within(section)
    .getAllByRole("heading", { name: group })
    .map((heading) => heading.closest('[data-slot="settings-row"]')!)
    .find((element) => element.textContent?.includes(label));
  return row?.querySelector('[data-slot="badge"]')?.textContent;
}

it("shows granted and revoked tools separately and updates commands, search and Mail when a connection is missing", async () => {
  const release = {
    ...update,
    otter: defineExtension({
      ...update.otter,
      permissions: [...update.otter.permissions, "agent.write"],
      contributes: {
        ...update.otter.contributes,
        tools: [
          { id: "read", title: "Read a note", action: "list" },
          { id: "add", title: "Write a note", action: "create" },
        ],
      },
    }),
  };
  const partial = S.decodeUnknownSync(installedExtension)({
    ...installed,
    release,
    grants: ["storage.local", "agent.read"],
  });
  app.list.mockResolvedValueOnce(snapshot({ installed: partial, latest: release }));
  app.mount();
  fireEvent.click(await screen.findByRole("button", { name: "Manage Studio Notes" }));
  expect(capabilityStatus("Agent tools", "Read a note")).toBe("Available");
  expect(capabilityStatus("Agent tools", "Write a note")).toBe("Access off");
  expect(capabilityStatus("Mail actions", "Save subject")).toBe("Access off");
  expect(capabilityStatus("Commands", "Find notes")).toBe("Available");
  expect(capabilityStatus("Search", "Studio Notes")).toBe("Available");
  expect(capabilityStatus("Modules", "Notes")).toBe("Available");
  act(() => setModuleVisible("ext-studio--notes--notes", false));
  expect(capabilityStatus("Modules", "Notes")).toBe("Hidden");
  fireEvent.click(screen.getByRole("button", { name: "Sidebar settings" }));
  expect(navigate).toHaveBeenLastCalledWith({
    to: "/settings/$pane",
    params: { pane: "modules" },
    search: { target: "module-ext-studio--notes--notes" },
  });
  expect(capabilityStatus("Commands", "Find notes")).toBe("Available");
  app.list.mockResolvedValueOnce(
    snapshot({ installed: { ...partial, connections: [] }, latest: release }, 2),
  );
  app.emit("catalog:changed", { owner: "copy-a" });
  await waitFor(() =>
    expect(capabilityStatus("Commands", "Find notes")).toBe("Needs a connection"),
  );
  expect(capabilityStatus("Search", "Studio Notes")).toBe("Needs a connection");
  expect(capabilityStatus("Agent tools", "Read a note")).toBe("Needs a connection");
  expect(capabilityStatus("Agent tools", "Write a note")).toBe("Access off");
  expect(capabilityStatus("Settings", "Notebooks")).toBe("Available");
});

it.each([
  ["Off", { installed: { ...installed, enabled: false } }],
  ["Access off", { installed: { ...installed, grants: [] } }],
  ["Unavailable", { blocked: "Withdrawn" }],
] satisfies [string, Partial<CatalogEntry>][])(
  "marks every installed contribution as %s when it cannot run",
  async (status, entry) => {
    app.list.mockResolvedValueOnce(snapshot(entry));
    app.mount();
    fireEvent.click(await screen.findByRole("button", { name: "Manage Studio Notes" }));
    expect(capabilityStatus("Commands", "Add note")).toBe(status);
    expect(capabilityStatus("Search", "Studio Notes")).toBe(status);
    expect(capabilityStatus("Mail actions", "Save subject")).toBe(status);
    expect(capabilityStatus("Modules", "Notes")).toBe(status);
    expect(capabilityStatus("Connections", "Notebook")).toBe(status);
    expect(screen.queryByRole("button", { name: "Sidebar settings" })).toBeNull();
  },
);
