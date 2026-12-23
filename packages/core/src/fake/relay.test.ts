import * as S from "effect/Schema";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import type { Platform } from "@otter/runtime/platform";
import { DEMO_ID_TOKEN, FAKE_RELAY_URL, installFakeRelay } from "./relay.ts";

const readSessions = S.decodeUnknownSync(S.Array(S.Struct({ userAgent: S.String })));
const call = async (method: string, path: string, body?: unknown) => {
  const response = await request(new URL(path, FAKE_RELAY_URL), {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const bodyValue: unknown = await response.json().catch(() => null);
  return { status: response.status, body: bodyValue };
};

let request: typeof globalThis.fetch;
let files: Platform["files"];
const start = (relaySession: Platform["relaySession"] = "cookie") =>
  installFakeRelay({ appVersion: "1.0", deviceName: "Robin's iPad", files, relaySession });

beforeEach(async () => {
  const saved = new Map<string, Uint8Array | string>();
  files = {
    read: async (path: string) => {
      const data = saved.get(path);
      return typeof data === "string" ? new TextEncoder().encode(data) : (data ?? null);
    },
    write: async (path: string, data: Uint8Array | string) => void saved.set(path, data),
  } as unknown as Platform["files"];
  request = await start();
});

describe("the made-up relay's Otter account", () => {
  it("keeps live sessions separate when two backends are running", async () => {
    const second = await start();
    await call("POST", "/v1/auth/sign-out");
    expect((await call("GET", "/v1/me")).status).toBe(401);
    expect((await second(new URL("/v1/me", FAKE_RELAY_URL))).status).toBe(200);
  });

  it("lists this device and two others, and signs one out", async () => {
    const names = async () =>
      readSessions((await call("GET", "/v1/auth/list-sessions")).body).map((s) =>
        decodeURIComponent(s.userAgent),
      );
    expect(await names()).toEqual([
      "Otter Mail/1.0 (Robin's iPad)",
      "Otter Mail/0.13.53 (Robin's MacBook Pro)",
      "Otter Mail/1.8.0 (Robin's iPhone)",
    ]);
    await call("POST", "/v1/auth/revoke-session", { token: "demo-mac" });
    expect(await names()).toHaveLength(2);
  });

  it("signs out, and in again with the pretend Google's token only", async () => {
    await call("POST", "/v1/auth/sign-out", {});
    expect((await call("GET", "/v1/me")).status).toBe(401);
    expect(
      (await call("POST", "/v1/auth/sign-in/social", { idToken: { token: "other" } })).status,
    ).toBe(401);
    const signedIn = await request(new URL("/v1/auth/sign-in/social", FAKE_RELAY_URL), {
      method: "POST",
      body: JSON.stringify({ provider: "google", idToken: { token: DEMO_ID_TOKEN } }),
    });
    expect(signedIn.headers.get("set-auth-token")).toBe("demo");
    expect((await call("GET", "/v1/me")).status).toBe(200);
  });

  it("ends signed out when the account is deleted, until an app with its own session starts", async () => {
    await call("POST", "/v1/auth/delete-user", {});
    expect((await call("GET", "/v1/me")).status).toBe(401);
    await new Promise((resolve) => setTimeout(resolve, 250));
    request = await start();
    expect((await call("GET", "/v1/me")).status).toBe(401);
    request = await start("bearer");
    expect((await call("GET", "/v1/me")).status).toBe(200);
  });
});
