import * as Effect from "effect/Effect";
import {
  bindAccountEvents,
  setTestHost,
  testHttpClient,
  setTestHttpClient,
} from "@otter/core/testing";
import type { Platform } from "@otter/core/extension-kit";
import { beforeEach, afterEach, it, expect, vi } from "vite-plus/test";
import {
  signInTodoist,
  todoistStatus,
  todoistAccessToken,
  replaceCredential,
  connection,
} from "./todoist-auth.ts";
vi.mock("@otter/core/extension-kit", async (original) => ({
  ...(await original<typeof import("@otter/core/extension-kit")>()),
  canImportLocalPreferences: Effect.sync(() => canImport),
}));
let canImport = true;
let host: Platform;
const secrets = new Map<string, string>();
const fetchMock = vi.fn<typeof fetch>();
let callbackState: "valid" | "wrong" | "denied" = "valid";
let authorization: URL;
const redirect = "https://mail.otterware.app/todoist-callback/";
beforeEach(() => {
  secrets.clear();
  canImport = true;
  fetchMock.mockReset();
  callbackState = "valid";
  setTestHttpClient(testHttpClient(fetchMock));
  host = {
    broadcast: vi.fn(),
    secrets: {
      get: async (k) => secrets.get(k) ?? null,
      set: async (k, v) => {
        secrets.set(k, v);
      },
      delete: async (k) => {
        secrets.delete(k);
      },
    },
    todoistSignIn: async (build) => {
      authorization = new URL(await build(redirect));
      return `${redirect}?${new URLSearchParams({ state: callbackState === "wrong" ? "wrong" : authorization.searchParams.get("state")!, ...(callbackState === "denied" ? { error: "access_denied" } : { code: "test-code" }) })}`;
    },
  } as Partial<Platform> as Platform;
  setTestHost(host);
});
afterEach(() => setTestHttpClient());
function ready() {
  fetchMock.mockResolvedValueOnce(Response.json({ client_id: "tdd_public" }));
  fetchMock.mockResolvedValueOnce(
    Response.json({ access_token: "access", refresh_token: "refresh", expires_in: 3600 }),
  );
}
it("uses S256 PKCE without a client secret and keeps tokens in backend secrets", async () => {
  ready();
  await Effect.runPromise(signInTodoist());
  expect(authorization.searchParams.get("code_challenge_method")).toBe("S256");
  const bytes = fetchMock.mock.calls[1]![1]!.body;
  if (!(bytes instanceof Uint8Array)) throw new Error("Missing token exchange form");
  const form = new URLSearchParams(new TextDecoder().decode(bytes));
  const verifier = form.get("code_verifier")!;
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
  );
  expect(authorization.searchParams.get("code_challenge")).toBe(
    btoa(String.fromCharCode(...digest))
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replace(/=+$/, ""),
  );
  expect(form.get("client_secret")).toBeNull();
  expect(form.get("redirect_uri")).toBe(redirect);
  expect(await Effect.runPromise(todoistAccessToken())).toBe("access");
  expect(fetchMock.mock.calls[0]![1]!.credentials).toBe("omit");
});
it.each(["wrong", "denied"] as const)(
  "rejects %s callbacks before exchanging tokens",
  async (value) => {
    callbackState = value;
    ready();
    await expect(Effect.runPromise(signInTodoist())).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(secrets.has("todoist-oauth")).toBe(false);
  },
);
it("serializes concurrent refreshes and stores the rotated refresh token", async () => {
  ready();
  await Effect.runPromise(signInTodoist());
  const saved = JSON.parse(secrets.get("todoist-oauth")!);
  saved.expiresAt = 0;
  saved.future = "keep";
  secrets.set("todoist-oauth", JSON.stringify(saved));
  fetchMock.mockResolvedValueOnce(
    Response.json({ access_token: "renewed", refresh_token: "rotated", expires_in: 3600 }),
  );
  expect(
    await Promise.all([
      Effect.runPromise(todoistAccessToken()),
      Effect.runPromise(todoistAccessToken()),
    ]),
  ).toEqual(["renewed", "renewed"]);
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(JSON.parse(secrets.get("todoist-oauth")!).refreshToken).toBe("rotated");
  expect(JSON.parse(secrets.get("todoist-oauth")!).future).toBe("keep");
});
it("refreshes a rejected token even before its local expiry", async () => {
  ready();
  await Effect.runPromise(signInTodoist());
  fetchMock.mockResolvedValueOnce(
    Response.json({ access_token: "renewed", refresh_token: "rotated", expires_in: 3600 }),
  );
  expect(await Effect.runPromise(todoistAccessToken("access"))).toBe("renewed");
});
it("does not reconnect after the user disconnects during consent", async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ client_id: "tdd_public" }));
  fetchMock.mockImplementationOnce(async () => {
    await Effect.runPromise(replaceCredential(null));
    return Response.json({ access_token: "access", refresh_token: "refresh" });
  });
  await expect(Effect.runPromise(signInTodoist())).rejects.toThrow("connection changed");
  expect(secrets.has("todoist-oauth")).toBe(false);
});
it("discards a consumed refresh token when its replacement cannot be recovered", async () => {
  ready();
  await Effect.runPromise(signInTodoist());
  fetchMock.mockResolvedValueOnce(Response.json({ access_token: "replacement", expires_in: 3600 }));
  await expect(Effect.runPromise(todoistAccessToken("access"))).rejects.toThrow("reconnect");
  expect(await Effect.runPromise(todoistAccessToken())).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it("a late refresh cannot overwrite the next connection or block its own refresh", async () => {
  ready();
  await Effect.runPromise(signInTodoist());
  let start!: () => void;
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  let finish!: (response: Response) => void;
  const response = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  fetchMock.mockImplementationOnce(() => {
    start();
    return response;
  });
  const old = Effect.runPromise(todoistAccessToken("access"));
  await started;
  await Effect.runPromise(replaceCredential(null));
  fetchMock.mockResolvedValueOnce(
    Response.json({ access_token: "new", refresh_token: "new-refresh", expires_in: 3600 }),
  );
  await Effect.runPromise(signInTodoist());
  fetchMock.mockResolvedValueOnce(
    Response.json({ access_token: "updated", refresh_token: "newer", expires_in: 3600 }),
  );
  const fresh = Effect.runPromise(todoistAccessToken("new"));
  finish(Response.json({ access_token: "old", refresh_token: "old-refresh", expires_in: 3600 }));
  await expect(old).rejects.toThrow("connection changed");
  expect(await fresh).toBe("updated");
  expect(await Effect.runPromise(todoistAccessToken())).toBe("updated");
});

it("a failed PKCE setup releases the sign-in lock", async () => {
  vi.spyOn(crypto.subtle, "digest").mockRejectedValueOnce(new Error("digest failed"));
  try {
    await expect(Effect.runPromise(signInTodoist())).rejects.toThrow("digest failed");
    ready();
    await Effect.runPromise(signInTodoist());
    expect(await Effect.runPromise(todoistAccessToken())).toBe("access");
  } finally {
    vi.restoreAllMocks();
  }
});

it("keeps the previous token if removing it after OAuth sign-in fails", async () => {
  secrets.set("todoist-token", "old");
  const owner = connection();
  vi.spyOn(host.secrets, "delete").mockRejectedValueOnce(new Error("locked"));
  ready();
  await expect(Effect.runPromise(signInTodoist())).rejects.toThrow("locked");
  expect(await Effect.runPromise(todoistAccessToken())).toBe("old");
  expect(connection()).toBe(owner);
  expect(host.broadcast).not.toHaveBeenCalled();
});

it("releases the old sign-in lock on disconnect and ignores consent from the earlier connection", async () => {
  let begin!: () => void;
  let answer!: (callback: string) => void;
  const waiting = new Promise<void>((resolve) => {
    begin = resolve;
  });
  const oldConsent = new Promise<string>((resolve) => {
    answer = resolve;
  });
  let previousState = "";
  vi.spyOn(host, "todoistSignIn").mockImplementationOnce(async (build) => {
    previousState = new URL(await build(redirect)).searchParams.get("state")!;
    begin();
    return oldConsent;
  });
  ready();
  const old = Effect.runPromise(signInTodoist());
  await waiting;
  await Effect.runPromise(replaceCredential(null));
  await Effect.runPromise(signInTodoist());
  answer(redirect + "?code=old&state=" + previousState);
  await expect(old).rejects.toThrow("connection changed");
  expect(await Effect.runPromise(todoistAccessToken())).toBe("access");
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it("retains the original credential on expiry and keeps it out of another account", async () => {
  bindAccountEvents("first");
  secrets.set("todoist-token", "installed");
  expect(await Effect.runPromise(todoistAccessToken())).toBe("installed");
  bindAccountEvents("first", false);
  expect(await Effect.runPromise(todoistStatus())).toEqual({ connected: false });
  await expect(Effect.runPromise(todoistAccessToken())).rejects.toThrow("connection changed");
  bindAccountEvents("first");
  expect(await Effect.runPromise(todoistAccessToken())).toBe("installed");

  canImport = false;
  bindAccountEvents("second");
  expect(await Effect.runPromise(todoistAccessToken())).toBeNull();
  await Effect.runPromise(replaceCredential("new"));
  expect(await Effect.runPromise(todoistAccessToken())).toBe("new");
  bindAccountEvents();
  expect(await Effect.runPromise(todoistAccessToken())).toBeNull();
  bindAccountEvents("second");
  expect(await Effect.runPromise(todoistAccessToken())).toBe("new");
  await Effect.runPromise(replaceCredential(null));
  expect(await Effect.runPromise(todoistAccessToken())).toBeNull();
});

it("drops a pending token exchange at an account switch", async () => {
  bindAccountEvents("first");
  fetchMock.mockResolvedValueOnce(Response.json({ client_id: "tdd_public" }));
  fetchMock.mockImplementationOnce(async () => {
    canImport = false;
    bindAccountEvents("second");
    await Effect.runPromise(replaceCredential("another"));
    return Response.json({ access_token: "stale", refresh_token: "stale" });
  });
  await expect(Effect.runPromise(signInTodoist())).rejects.toThrow("connection changed");
  expect(await Effect.runPromise(todoistAccessToken())).toBe("another");
  expect([...secrets.values()].some((value) => value.includes("stale"))).toBe(false);
});

it("uses a still-valid stored token when the original exchange returned a null refresh token", async () => {
  secrets.set(
    "todoist-oauth",
    JSON.stringify({
      clientId: "client",
      accessToken: "access",
      refreshToken: null,
      expiresAt: Date.parse("2099-01-01T00:00:00Z"),
    }),
  );
  expect(await Effect.runPromise(todoistAccessToken())).toBe("access");
  expect(fetchMock).not.toHaveBeenCalled();
});
