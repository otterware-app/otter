import type { ConnectionOptions } from "@otter/contracts";
import * as Effect from "effect/Effect";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { connectionAction, registerConnectionProvider } from "./registry.ts";
import { type Platform } from "../platform.ts";
import { setTestHost } from "../test-host.ts";

setTestHost({ broadcast: () => {}, log: () => {} } as unknown as Platform);

const row = { id: "a", label: "A", signedIn: true, resources: [] };
const connect = vi.fn((_options: ConnectionOptions) => Effect.succeed(row));
const reauthorize = vi.fn((_id: string, _options: ConnectionOptions) => Effect.succeed(row));
let unregister = () => {};

function provide(id: string, source: "extension" | "account" = "account") {
  unregister = registerConnectionProvider({
    id,
    title: id,
    source,
    resources: ["mail"],
    list: () => Effect.succeed([row]),
    connect,
    reauthorize,
  });
}

afterEach(() => {
  unregister();
  vi.clearAllMocks();
});

type Request = Parameters<typeof connectionAction>[1];
const run = (action: Parameters<typeof connectionAction>[0], request: object) =>
  Effect.runPromise(connectionAction(action, { owner: null, ...request } as Request));

it("connects with a trimmed address and each service once, and nothing else asked", async () => {
  provide("microsoft");
  const services = ["mail", "mail"];
  const request = { provider: "microsoft", email: " a@b.c ", services, sharedMail: "address" };
  expect(await run("connect", request)).toMatchObject({ id: "a", provider: "microsoft" });
  expect(connect.mock.calls[0]![0]).toEqual({ email: "a@b.c", services: ["mail"] });
  await run("connect", { provider: "microsoft" });
  expect(connect.mock.calls[1]![0]).toEqual({});
});

it("reauthorizes with shared mail for Microsoft only, never an address", async () => {
  provide("microsoft");
  const request = { provider: "microsoft", id: "a", email: 1 };
  await run("reauthorize", { ...request, sharedMail: "directory" });
  await run("reauthorize", { ...request, sharedMail: "everything" });
  expect(reauthorize.mock.calls.map(([, options]) => options)).toEqual([
    { sharedMail: "directory" },
    {},
  ]);
  unregister();
  provide("google");
  await run("reauthorize", { ...request, provider: "google", sharedMail: "directory" });
  expect(reauthorize.mock.lastCall![1]).toEqual({});
});

it("knows an extension's connections by its own name", async () => {
  provide("notes", "extension");
  expect(await run("check", { provider: "notes", id: "notes:a" })).toMatchObject({ id: "notes:a" });
  for (const id of ["a", "notes:", "other:a", undefined])
    await expect(run("check", { provider: "notes", id })).rejects.toThrow("Choose a connection.");
});

it.each([
  ["another account's request", { owner: "x", provider: "nowhere" }, /account/i],
  ["an unknown provider", { provider: "nowhere", email: "" }, "isn't available"],
  ["a blank address", { provider: "google", email: " ", services: [] }, "Enter an email address."],
  ["an address that isn't text", { provider: "google", email: 1 }, "Enter an email address."],
  ["no services", { provider: "google", services: [] }, "Choose a supported service."],
  ["services that aren't a list", { provider: "google", services: "mail" }, "Choose a supported"],
  ["an undeclared service", { provider: "google", services: ["calendar"] }, "Choose a supported"],
  ["an unknown service", { provider: "google", services: ["mail", "x"] }, "Choose a supported"],
])("refuses %s", async (_, request, message) => {
  provide("google");
  await expect(run("connect", request)).rejects.toThrow(message);
  expect(connect).not.toHaveBeenCalled();
});
