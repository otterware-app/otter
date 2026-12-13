import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const host = vi.hoisted(() => ({ browser: { run: async () => "ok" } }));

vi.mock("../../runtime/logger.ts", () => ({ logger: { info: vi.fn() } }));
vi.mock("../../runtime/platform.ts", () => ({ platform: () => host }));
vi.mock("../../identity/otter-account.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getOtterAccountFlags: () => ({ flags: {}, entitlements: new Set() }),
}));

const { agentTools, hostsTools } = await import("./index.ts");
const { followUiPreferences } = await import("../../runtime/modules.ts");
const { browserTools } = await import("./browser.ts");
const { calendarTools } = await import("./calendar.ts");
const { mailTools } = await import("./mail.ts");
const { themeTools } = await import("./themes.ts");

const caller = { mode: async () => "full-access" as const, turn: () => null, files: {} as never };
const names = () => new Set(agentTools(caller).map((t) => t.name));
const has = (tools: { name: string }[]) => tools.every((t) => names().has(t.name));
const hasNone = (tools: { name: string }[]) => tools.every((t) => !names().has(t.name));
const turnOff = (modules: Record<string, boolean>) =>
  followUiPreferences({ "otter:modules": JSON.stringify(modules) });

beforeEach(() => followUiPreferences({}));

describe("agentTools", () => {
  it("has every module's tools before the user chooses", () => {
    expect(has([...mailTools, ...calendarTools, ...browserTools, ...themeTools])).toBe(true);
    expect(hostsTools()).toBe(true);
  });

  it("leaves out a module's tools while the user has it off", () => {
    turnOff({ calendar: false });
    expect(hasNone(calendarTools)).toBe(true);
    expect(has(mailTools)).toBe(true);

    turnOff({ browser: false });
    expect(hasNone(browserTools)).toBe(true);
    expect(has(calendarTools)).toBe(true);

    turnOff({ mail: false });
    expect(hasNone(mailTools)).toBe(true);
    expect(has(themeTools)).toBe(true);

    turnOff({ mail: true });
    expect(has([...mailTools, ...calendarTools, ...browserTools])).toBe(true);
  });

  it("hosts no tools with mail, calendar and the browser all off", () => {
    turnOff({ mail: false, calendar: false, browser: false });
    expect(hostsTools()).toBe(false);
    expect(has(themeTools)).toBe(true);
  });
});
