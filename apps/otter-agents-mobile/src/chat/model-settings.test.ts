import { agentApi, type ProvidersState } from "@otter/client/agents/api";
import { useChats } from "@otter/client/agents/chat-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { saveModelSettings } from "./model-settings.ts";

const owner = { id: "local", userId: "user", legacy: false };
const snapshot: ProvidersState = { providers: [], kinds: [], others: [], selected: null };
const before = useChats.getState().owner;
beforeEach(() => {
  useChats.setState({ owner });
});
afterEach(() => {
  vi.restoreAllMocks();
  useChats.setState({ owner: before });
});

describe("model sheet updates", () => {
  it("writes in tap order and a rejected first patch does not drop the next", async () => {
    const first = Promise.withResolvers<ProvidersState>();
    const update = vi
      .spyOn(agentApi, "updateSettings")
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue(snapshot);
    const started = saveModelSettings(owner, { selected: "first" });
    const following = saveModelSettings(owner, { selected: "second" });
    expect(update).toHaveBeenCalledExactlyOnceWith({ selected: "first" });
    first.reject(new Error("Cannot save"));
    await expect(started).rejects.toThrow("Cannot save");
    expect(await following).toBe(snapshot);
    expect(update).toHaveBeenLastCalledWith({ selected: "second" });
  });

  it("discards pending and queued updates from the old sign-in without stalling a reconnect", async () => {
    const first = Promise.withResolvers<ProvidersState>();
    const update = vi
      .spyOn(agentApi, "updateSettings")
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue(snapshot);
    const started = saveModelSettings(owner, { selected: "first" });
    const queued = saveModelSettings(owner, { selected: "queued" });
    const next = { ...owner };
    useChats.setState({ owner: next });
    expect(await saveModelSettings(next, { selected: "current" })).toBe(snapshot);
    first.resolve(snapshot);
    expect(await started).toBeUndefined();
    expect(await queued).toBeUndefined();
    expect(update.mock.calls).toEqual([[{ selected: "first" }], [{ selected: "current" }]]);
  });
});
