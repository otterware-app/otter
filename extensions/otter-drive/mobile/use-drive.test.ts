// @vitest-environment jsdom
import { useDriveStatus } from "@otter/extension-otter-drive/shared/hooks";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook } from "@testing-library/react";
import { createElement, type PropsWithChildren } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { readDrive, runDriveChange, saveDrive, useDriveChange } from "./use-drive.ts";

const notice = vi.fn();
const storage = new Map<string, string>();
vi.mock("@otter/client/host", () => ({ host: () => ({ notice, storage }) }));

const events = new Map<string, (value: null) => void>();

beforeEach(() => {
  notice.mockClear();
  storage.clear();
  events.clear();
  vi.stubGlobal("desktopBridge", {
    rpc: () => {},
    on: (name: string, listener: (value: null) => void) => {
      events.set(name, listener);
      return () => events.delete(name);
    },
  });
});
afterEach(cleanup);

it("runs a change from the first render, before the session began, until the account changes", async () => {
  const client = new QueryClient();
  const { result } = renderHook(
    () => {
      useDriveStatus();
      return useDriveChange("my-drive");
    },
    {
      wrapper: ({ children }: PropsWithChildren) =>
        createElement(QueryClientProvider, { client }, children),
    },
  );
  const write = vi.fn(async () => "created");
  const startChange = result.current;
  expect(await startChange()(write)).toEqual({ value: "created" });

  const confirm = startChange();
  events.get("otterDrive:account")!(null);
  expect(await confirm(write)).toBeNull();
  expect(write).toHaveBeenCalledOnce();
});

it("restores only the last drive belonging to the current account copy", () => {
  storage.set("drive:place", "unowned");
  expect(readDrive("A")).toBe("");
  saveDrive("A", "A-team");
  expect(readDrive("B")).toBe("");
  saveDrive("B", "B-team");
  saveDrive(null, "unowned");
  expect(readDrive(null)).toBe("");
  expect(readDrive("A")).toBe("A-team");
  expect(readDrive("B")).toBe("B-team");
});

it("a native prompt cannot confirm a write for a replaced account", async () => {
  let signedIn = true;
  const refresh = vi.fn(async () => {});
  const scope = { sameSession: () => signedIn, sameTarget: () => true, refresh };
  const write = vi.fn(async () => "created");
  signedIn = false;
  expect(await runDriveChange(scope, write, "Saved")).toBeNull();
  expect(write).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
  expect(notice).not.toHaveBeenCalled();
});

it("stops a batch when its session ends and leaves the replacement account alone", async () => {
  let signedIn = true;
  const refresh = vi.fn(async () => {});
  const scope = { sameSession: () => signedIn, sameTarget: () => true, refresh };
  const uploaded: string[] = [];
  const done = await runDriveChange(
    scope,
    async (current) => {
      for (const photo of ["first", "second"]) {
        if (!current()) break;
        uploaded.push(photo);
        signedIn = false;
      }
    },
    "Uploaded",
  );
  expect(uploaded).toEqual(["first"]);
  expect(done).toBeNull();
  expect(refresh).not.toHaveBeenCalled();
  expect(notice).not.toHaveBeenCalled();
});

it("refreshes an accepted change, but a recycled row cannot show a notice or open the result", async () => {
  let active = true;
  const refresh = vi.fn(async () => {
    active = false;
  });
  const scope = { sameSession: () => true, sameTarget: () => active, refresh };
  expect(await runDriveChange(scope, async () => "folder", "Created")).toBeNull();
  expect(refresh).toHaveBeenCalledOnce();
  expect(notice).not.toHaveBeenCalled();
});

it("returns the result after refresh and reports errors only to the same owner", async () => {
  let current = true;
  const scope = { sameSession: () => current, sameTarget: () => true, refresh: async () => {} };
  expect(await runDriveChange(scope, async () => 3, "Saved")).toEqual({ value: 3 });
  expect(notice).toHaveBeenCalledWith({ tone: "success", title: "Saved" });
  expect(
    await runDriveChange(scope, async () => {
      throw new Error("Offline");
    }),
  ).toBeNull();
  expect(notice).toHaveBeenCalledWith({ tone: "error", title: "Offline" });
  expect(
    await runDriveChange(scope, async () => {
      current = false;
      throw new Error("Old session");
    }),
  ).toBeNull();
  expect(notice).toHaveBeenCalledTimes(2);
});
