import * as Effect from "effect/Effect";
import * as ConfigProvider from "effect/ConfigProvider";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { type Platform } from "@otter/core";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { appInfoEnv, SECRETS_UNAVAILABLE } from "./backend-protocol.ts";

const requestMain = vi.hoisted(() => vi.fn());

vi.mock("./main-link.ts", () => ({ requestMain, tellMain: vi.fn() }));
vi.mock("./logger.ts", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("./os/backend.ts", () => ({ backendOS: { deviceName: () => "Test" } }));
vi.mock("./services/gmail-oauth.ts", () => ({ googleAuth: {} }));
vi.mock("./services/mail-socket.ts", () => ({ connectMailSocket: vi.fn() }));
vi.mock("./services/microsoft-oauth.ts", () => ({ microsoftAuth: {} }));
vi.mock("./services/private-catalog.ts", () => ({ privateCatalog: {} }));
vi.mock("./services/support-diagnostics.ts", () => ({ desktopSupportDiagnostics: vi.fn() }));
vi.mock("./services/todoist-oauth.ts", () => ({ todoistSignIn: vi.fn() }));

let stateDir: string;
let secrets: Platform["secrets"];
let UserError: typeof import("@otter/core").UserError;
const stored = (name = "secrets.json") => fs.readFile(path.join(stateDir, name), "utf8");

beforeEach(async () => {
  stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "otter-secrets-"));
  const app = { stateDir, version: "0.0.0", packaged: false, resourcesPath: stateDir };
  vi.stubEnv("OTTER_APP_INFO", appInfoEnv({ ...app, errorReports: false }).OTTER_APP_INFO);
  vi.resetModules();
  ({ UserError } = await import("@otter/core"));
  ({ secrets } = await Effect.runPromise((await import("./platform.ts")).desktopPlatform()));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(stateDir, { recursive: true, force: true });
});

it("keeps the existing secret when the keychain won't seal a replacement", async () => {
  const name = "google:me@otter.example";
  requestMain.mockResolvedValueOnce("c2VhbGVk");
  await secrets.set(name, "refresh-token");
  requestMain.mockRejectedValueOnce(new Error(SECRETS_UNAVAILABLE));
  const failed = secrets.set(name, "new-token");
  await expect(failed).rejects.toBeInstanceOf(UserError);
  await expect(failed).rejects.toThrow(SECRETS_UNAVAILABLE);

  const other = new Error("Error while encrypting the text.");
  requestMain.mockRejectedValueOnce(other);
  await expect(secrets.set(name, "new-token")).rejects.toBe(other);
  expect(JSON.parse(await stored())).toEqual({ [name]: "c2VhbGVk" });
});

it("keeps a copy of a damaged file before writing a new one", async () => {
  const damaged = '{"otter-session":"c2Vz';
  await fs.writeFile(path.join(stateDir, "secrets.json"), damaged);
  expect(await secrets.get("otter-session")).toBeNull();
  requestMain.mockResolvedValueOnce("bmV3");
  await secrets.set("otter-session", "new");
  expect(JSON.parse(await stored())).toEqual({ "otter-session": "bmV3" });
  expect(await stored("secrets.damaged.json")).toBe(damaged);
});

it("refuses to write over secrets it couldn't open, and reads them once it can", async () => {
  const file = path.join(stateDir, "secrets.json");
  const aside = path.join(stateDir, "aside");
  await fs.writeFile(aside, '{"todoist-token":"a2VwdA=="}');
  await fs.mkdir(file);
  expect(await secrets.get("todoist-token")).toBeNull();
  requestMain.mockResolvedValueOnce("bmV3");
  await expect(secrets.set("otter-session", "new")).rejects.toThrow("EISDIR");
  await fs.rmdir(file);
  await fs.rename(aside, file);
  requestMain.mockResolvedValueOnce("kept");
  expect(await secrets.get("todoist-token")).toBe("kept");
});

it("takes the relay address from this backend's configuration", async () => {
  const { desktopPlatform } = await import("./platform.ts");
  const build = (url: string) =>
    Effect.runPromise(
      desktopPlatform().pipe(
        Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ OTTER_RELAY_URL: url }))),
      ),
    );
  const [local, production] = await Promise.all([build("  http://localhost:8787  "), build(" ")]);
  expect(local.relayUrl).toBe("http://localhost:8787");
  expect(production.relayUrl).toBe("https://relay.otterware.app");
});
