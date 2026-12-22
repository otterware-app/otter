import { extensionPreference } from "@otter/contracts/modules";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const host = vi.hoisted(() => ({ browser: { run: async () => "ok" } }));

vi.mock("@otter/runtime/logger", () => ({ logger: { info: vi.fn() } }));
vi.mock("@otter/runtime/platform", () => ({ platform: () => host }));
vi.mock("@otter/runtime/identity/otter-account", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getOtterAccountFlags: () => ({ flags: {}, entitlements: new Set() }),
}));

import * as Effect from "effect/Effect";
import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import { activateExtensions } from "@otter/runtime/extensions";
import { createRouter } from "@otter/runtime/ipc";
import { afterEach } from "vite-plus/test";
const { agentTools, hostsTools } = await import("@otter/extension-agents/core/tools/index");
const { followUiPreferences } = await import("@otter/runtime/modules");
const { default: browser } = await import("@otter/extension-browser/core");
const browserTools = browser.manifest.contributes.tools!.map(({ id }) => ({ name: id }));
const { default: calendar } = await import("@otter/extension-calendar/core");
const calendarTools = calendar.manifest.contributes.tools!.map(({ id }) => ({ name: id }));
const { default: mail } = await import("@otter/extension-mail/core");
const mailTools = mail.manifest.contributes.tools!.map(({ id }) => ({ name: id }));
const { themeTools } = await import("@otter/extension-agents/core/tools/themes");

const caller = {
  mode: () => Effect.succeed("full-access" as const),
  turn: () => null,
  files: {} as never,
};
const names = () => new Set(Effect.runSync(agentTools(caller)).map((t) => t.name));
const has = (tools: { name: string }[]) => tools.every((t) => names().has(t.name));
const hasNone = (tools: { name: string }[]) => tools.every((t) => !names().has(t.name));
const setChoices = (modules: Record<string, boolean>) =>
  followUiPreferences({ "otter:modules": JSON.stringify(modules) });

let scope: Scope.Closeable;
beforeEach(async () => {
  followUiPreferences({});
  scope = Scope.makeUnsafe();
  await Effect.runPromise(
    Scope.provide(activateExtensions(createRouter(), [mail, calendar, browser]), scope),
  );
});
afterEach(() => Effect.runPromise(Scope.close(scope, Exit.void)));

describe("agentTools", () => {
  it("has every module's tools before the user chooses", () => {
    expect(has([...mailTools, ...calendarTools, ...browserTools, ...themeTools])).toBe(true);
    expect(Effect.runSync(hostsTools)).toBe(true);
  });

  it("keeps tools when their workspaces are hidden in the rail", () => {
    setChoices({ mail: false, calendar: false, browser: false });
    expect(has([...mailTools, ...calendarTools, ...browserTools])).toBe(true);
    expect(names().has("list_connections")).toBe(true);
    expect(Effect.runSync(hostsTools)).toBe(true);
  });

  it("leaves out tools while their package is disabled", () => {
    setChoices({ [extensionPreference("calendar")]: false });
    expect(hasNone(calendarTools)).toBe(true);
    expect(has(mailTools)).toBe(true);

    setChoices({ [extensionPreference("browser")]: false });
    expect(hasNone(browserTools)).toBe(true);
    expect(has(calendarTools)).toBe(true);

    setChoices({ [extensionPreference("mail")]: false });
    expect(hasNone(mailTools)).toBe(true);
    expect(has(themeTools)).toBe(true);

    setChoices({ [extensionPreference("mail")]: true });
    expect(has([...mailTools, ...calendarTools, ...browserTools])).toBe(true);
  });

  it("hosts no tools with mail, calendar and the browser all off", () => {
    setChoices(
      Object.fromEntries(
        ["mail", "calendar", "browser"].map((id) => [extensionPreference(id), false]),
      ),
    );
    expect(Effect.runSync(hostsTools)).toBe(false);
    expect(has(themeTools)).toBe(true);
  });
});
