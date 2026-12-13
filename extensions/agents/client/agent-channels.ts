import { useCallback, useEffect, useState } from "react";
import { host } from "@otter/client/host";
import { useLatest } from "@otter/client/use-latest";
import { agentApi, type AgentChannel } from "./api.ts";
import { get, useChats } from "./chat-state.ts";

const failed = (what: string, error: unknown) =>
  host().notice({
    tone: "error",
    title: `${what}: ${error instanceof Error ? error.message : String(error)}`,
  });

/**
 * The ways in an agent's gateway sends to Otter by (its plugin's tokens): those `shows` keeps,
 * making one named `label`, and removing one. Signed out of Otter, there are none to have.
 */
export function useAgentChannels(label: string, shows: (channel: AgentChannel) => boolean) {
  const owner = useChats((s) => s.owner);
  const [shownOwner, setShownOwner] = useState(owner);
  const [channels, setChannels] = useState<AgentChannel[] | null>(null);
  /** The one just made, with its token, shown only now. */
  const [made, setMade] = useState<{ token: string; relayUrl: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [signedOut, setSignedOut] = useState(false);
  const showsRef = useLatest(shows);
  if (shownOwner !== owner) {
    setShownOwner(owner);
    setChannels(null);
    setMade(null);
    setBusy(false);
    setSignedOut(false);
  }

  const load = useCallback(
    async () => {
      if (!owner || get().owner !== owner) return;
      try {
        const { channels } = await agentApi.channels();
        if (get().owner === owner) setChannels(channels.filter((c) => showsRef.current(c)));
      } catch {
        if (get().owner === owner) setSignedOut(true);
      }
    },
    // oxlint-disable-next-line react/memo-dependencies -- Listed again for another agent's name.
    [label, owner, showsRef],
  );
  useEffect(() => void load(), [load]);

  const make = async () => {
    if (!owner || get().owner !== owner) return;
    setBusy(true);
    try {
      const channel = await agentApi.makeChannel(label);
      if (get().owner !== owner) return;
      setMade(channel);
      await load();
    } catch (error) {
      if (get().owner === owner) failed("Could not set it up", error);
    } finally {
      if (get().owner === owner) setBusy(false);
    }
  };

  const remove = async (id: string) => {
    if (!owner || get().owner !== owner) return;
    try {
      await agentApi.deleteChannel(id);
      await load();
    } catch (error) {
      if (get().owner === owner) failed("Could not remove it", error);
    }
  };

  return { channels, made, busy, signedOut: !owner || signedOut, make, remove };
}

/** What a channel's row says of it: when its gateway last sent, if ever. */
export const channelLastSent = (c: AgentChannel) =>
  c.lastUsedAt ? `Last sent ${new Date(c.lastUsedAt).toLocaleString()}` : "Nothing sent yet";
