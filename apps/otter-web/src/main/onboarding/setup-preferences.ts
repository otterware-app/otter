import { settingsApi } from "@otter/client/settings";
import { useLayoutEffect, useRef, useState } from "react";

import { listen } from "@otter/client/bridge";
import type { SettingsPatch, SyncSettings } from "@otter/contracts/settings";
import { toast } from "@otter/ui/components/toast";

type Change = Pick<SettingsPatch, "notificationsMode" | "launchAtLogin">;

export function setupPreferences(render: (settings: SyncSettings) => void) {
  let active = true;
  let broadcasts = 0;
  let committed: SyncSettings | undefined;
  const pending: Array<{ patch: Change }> = [];
  function publish() {
    if (!committed) return;
    const shown = { ...committed };
    for (const { patch } of pending) Object.assign(shown, patch);
    render(shown);
  }
  async function load() {
    try {
      const saved = await settingsApi.get();
      if (active && !committed) {
        committed = saved;
        publish();
      }
    } catch (error) {
      if (active && !committed)
        toast.error("Failed to load settings", { description: String(error) });
    }
  }
  function sync(settings: SyncSettings) {
    if (!active) return;
    broadcasts++;
    committed = settings;
    publish();
  }

  async function update(patch: Change) {
    if (!active) return;
    const before = broadcasts;
    const write = { patch };
    pending.push(write);
    publish();
    try {
      const saved = await settingsApi.set(patch);
      const index = pending.indexOf(write);
      if (!active || index < 0) return;
      // Core serializes these writes. A later receipt already includes the
      // earlier ones, but not what the user picked while it was in flight.
      pending.splice(0, index + 1);
      // Settings events arrive in commit order, ahead of the originating reply.
      if (before === broadcasts) committed = saved;
      publish();
    } catch (error) {
      const index = pending.indexOf(write);
      if (!active || index < 0) return;
      pending.splice(index, 1);
      publish();
      toast.error("Failed to save", { description: String(error) });
    }
  }
  return {
    load,
    sync,
    update,
    close: () => {
      active = false;
      pending.length = 0;
    },
  };
}

export function useSetupPreferences() {
  const [settings, setSettings] = useState<SyncSettings | null>(null);
  const editor = useRef<ReturnType<typeof setupPreferences> | null>(null);
  useLayoutEffect(() => {
    const session = setupPreferences(setSettings);
    editor.current = session;
    const off = listen("settings:changed", session.sync);
    void session.load();
    return () => {
      editor.current = null;
      session.close();
      off();
    };
  }, []);
  return { settings, update: (patch: Change) => editor.current?.update(patch) };
}
