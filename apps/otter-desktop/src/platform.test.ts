import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { UserError } from "@otter/core";
import { expect, it, vi } from "vite-plus/test";

import { desktopPlatform } from "./platform.ts";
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

it("keeps the existing secret when the keychain won't seal a replacement", async () => {
  const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "otter-secrets-"));
  try {
    vi.stubEnv(
      "OTTER_APP_INFO",
      appInfoEnv({
        stateDir,
        version: "0.0.0",
        packaged: false,
        resourcesPath: stateDir,
        errorReports: false,
      }).OTTER_APP_INFO,
    );
    const { secrets } = desktopPlatform();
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
    const saved = await fs.readFile(path.join(stateDir, "secrets.json"), "utf8");
    expect(JSON.parse(saved)).toEqual({ [name]: "c2VhbGVk" });
  } finally {
    vi.unstubAllEnvs();
    await fs.rm(stateDir, { recursive: true, force: true });
  }
});
