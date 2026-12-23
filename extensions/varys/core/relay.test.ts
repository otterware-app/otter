import { evaluate } from "@otter/core/extension-kit";
import * as Effect from "effect/Effect";
import { setTestHost, type Platform } from "@otter/core/testing";
import type { Varys } from "@generalpursuit/varys";
import { errAsync, okAsync } from "neverthrow";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { VarysSettings } from "./settings.ts";

setTestHost({ kind: "web", appVersion: "test", log: () => {} } as unknown as Platform);
const account = vi.hoisted(() => ({ user: { id: "u1" } as unknown }));

const channels = vi.hoisted(() => ({
  made: [] as string[],
  deleted: [] as string[],
}));

vi.mock("@otter/core/extension-kit", async (original) => ({
  ...(await original<typeof import("@otter/core/extension-kit")>()),

  getOtterUser: () => account.user,
  onOtterAccountChange: () => {},
  makeAgentChannel: (label: string) =>
    evaluate(() => {
      channels.made.push(label);
      return {
        channel: { id: "ch-1", label, createdAt: 0, lastUsedAt: null },
        token: "otter_ch_secret",
        relayUrl: "https://relay.otterware.app",
      };
    }),
  deleteAgentChannel: (id: string) => evaluate(() => void channels.deleted.push(id)),
}));

const { registerRelay, removeRelay, revokeGrant } = await import("./relay.ts");

const relay = { set: vi.fn(), remove: vi.fn() };
const revoke = vi.fn();
const varys = { relay, revoke } as unknown as Varys;
const settings = { relayChannel: "ch-1" } as VarysSettings;
const current = Effect.succeed(true);

beforeEach(() => {
  channels.made = [];
  channels.deleted = [];
  account.user = { id: "u1" };
  relay.set.mockReset();
  relay.remove.mockReset();
  revoke.mockReset();
});

describe("varys's relay", () => {
  it("gives this device's grant a channel of the account's, so the owner copies nothing", async () => {
    relay.set.mockReturnValue(
      okAsync({
        address: "https://relay.otterware.app",
        lastDeliveredAt: null,
        lastFailure: null,
        waiting: 0,
      }),
    );
    expect(await Effect.runPromise(registerRelay(current, varys, "Otter on the web"))).toBe("ch-1");
    expect(channels.made).toEqual(["varys · Otter on the web"]);
    expect(relay.set).toHaveBeenCalledWith({
      address: "https://relay.otterware.app",
      token: "otter_ch_secret",
    });
  });

  it("deletes the channel when varys doesn't take it, and says why", async () => {
    relay.set.mockReturnValue(
      errAsync({ code: "RELAY_REFUSED", message: "That relay isn't one varys can reach." }),
    );
    await expect(
      Effect.runPromise(registerRelay(current, varys, "Otter on the web")),
    ).rejects.toThrow("That relay isn't one varys can reach.");
    expect(channels.deleted).toEqual(["ch-1"]);
  });

  it("discards the channel once and hides its token if registration throws", async () => {
    relay.set.mockRejectedValue(new Error("Rejected otter_ch_secret"));
    await expect(Effect.runPromise(registerRelay(current, varys, "Otter"))).rejects.toThrow(
      /^Rejected \[redacted\]$/,
    );
    expect(channels.deleted).toEqual(["ch-1"]);
  });

  it("needs the Otter account", async () => {
    account.user = null;
    await Effect.runPromise(registerRelay(current, varys, "Otter on the web"));
    expect(channels.made).toEqual([]);
  });

  it("still deletes the channel if relay removal throws", async () => {
    relay.remove.mockRejectedValue(new Error("offline"));
    await Effect.runPromise(removeRelay(current, varys, settings));
    expect(relay.remove).toHaveBeenCalledOnce();
    expect(channels.deleted).toEqual(["ch-1"]);
  });

  it("stops varys telling the relay and deletes the channel when the account signs out", async () => {
    relay.remove.mockReturnValue(okAsync(undefined));
    await Effect.runPromise(removeRelay(current, varys, { ...settings }));
    expect(relay.remove).toHaveBeenCalled();
    expect(channels.deleted).toEqual(["ch-1"]);
  });
});

describe("disconnecting", () => {
  it("ends this device's grant in varys, and deletes the channel", async () => {
    revoke.mockReturnValue(okAsync(undefined));
    expect(await Effect.runPromise(revokeGrant(current, varys, { ...settings }))).toBe(true);
    expect(revoke).toHaveBeenCalled();
    expect(relay.remove).not.toHaveBeenCalled();
    expect(channels.deleted).toEqual(["ch-1"]);
  });

  it("still deletes the channel if revocation throws", async () => {
    revoke.mockRejectedValue(new Error("offline"));
    expect(await Effect.runPromise(revokeGrant(current, varys, settings))).toBe(false);
    expect(revoke).toHaveBeenCalledOnce();
    expect(channels.deleted).toEqual(["ch-1"]);
  });

  it("is done when the grant is gone already", async () => {
    revoke.mockReturnValue(errAsync({ code: "UNAUTHORIZED", message: "Sign in again." }));
    expect(await Effect.runPromise(revokeGrant(current, varys, { ...settings }))).toBe(true);
  });

  it("deletes the channel even when varys can't be reached, and says so", async () => {
    revoke.mockReturnValue(errAsync({ code: "unreachable", message: "varys doesn't answer." }));
    expect(await Effect.runPromise(revokeGrant(current, varys, { ...settings }))).toBe(false);
    expect(channels.deleted).toEqual(["ch-1"]);
  });
});
