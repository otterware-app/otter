import { expect, it, vi } from "vite-plus/test";

import { importSwiftMailState } from "./migration.ts";

function profile() {
  const saved = new Map<string, Uint8Array>();
  return {
    read: async (name: string) => saved.get(name) ?? null,
    write: vi.fn(async (name: string, value: string | Uint8Array) => {
      saved.set(name, typeof value === "string" ? new TextEncoder().encode(value) : value);
    }),
    stored(name: string) {
      const bytes = saved.get(name);
      return bytes && JSON.parse(new TextDecoder().decode(bytes));
    },
  };
}

it("imports Swift mailboxes and associates aliases with the original account", async () => {
  const files = profile();
  const owner = "owner@example.test";
  const alias = { address: "work@example.test", name: "Work" };
  await importSwiftMailState(files, {
    "otter:mailboxes": JSON.stringify([
      { email: "Owner@Example.test", name: "Owner", displayName: "Office" },
      { email: alias.address, name: "Work", parent: owner },
      { email: "team@example.test", name: "Team", outlook: true },
    ]),
    "otter:addresses": JSON.stringify({
      sendAs: { [owner]: [alias.address] },
      aliasMailboxes: { [owner]: [alias] },
    }),
    ui: { "otter:theme-source": "dark" },
    sync: { notificationsMode: "off" },
  });
  expect(files.stored("accounts.json")).toEqual([
    {
      id: owner,
      email: owner,
      name: "Owner",
      displayName: "Office",
      provider: "gmail",
      sendAs: [alias.address],
      aliasMailboxes: [alias],
    },
    { id: "team@example.test", email: "team@example.test", name: "Team", provider: "outlook" },
  ]);
  expect(files.stored("ui-preferences.json")).toEqual({ "otter:theme-source": "dark" });
  expect(files.stored("settings.json")).toEqual({ notificationsMode: "off" });
});

it("resumes a partial import without restoring removed mailboxes or overwriting newer choices", async () => {
  const files = profile();
  await files.write("accounts.json", "[]");
  await files.write("settings.json", JSON.stringify({ errorReports: false }));
  files.write.mockClear();
  const legacy = {
    "otter:mailboxes": JSON.stringify([{ email: "removed@example.test", name: "Old" }]),
    ui: { "otter:theme-source": "system" },
    sync: { errorReports: true },
  };
  await importSwiftMailState(files, legacy);
  await importSwiftMailState(files, legacy);
  expect(files.write).toHaveBeenCalledExactlyOnceWith(
    "ui-preferences.json",
    JSON.stringify(legacy.ui),
  );
  expect(files.stored("accounts.json")).toEqual([]);
  expect(files.stored("settings.json")).toEqual({ errorReports: false });
});
