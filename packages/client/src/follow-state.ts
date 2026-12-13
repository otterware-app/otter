import type { Events } from "@otter/contracts/events";
import { ipc, listen } from "./bridge.ts";

// Subscribe before asking for the snapshot. A change or an unmount wins over a delayed read.
export function followState<K extends keyof Events & string>(
  channel: K,
  read: () => Promise<Events[K]>,
  update: (value: Events[K]) => void,
  onError?: (error: unknown) => void,
) {
  let active = true;
  let changed = false;
  const off = listen(channel, (value) => {
    changed = true;
    if (active) update(value);
  });
  void read().then(
    (value) => {
      if (active && !changed) update(value);
    },
    (error: unknown) => {
      if (active && !changed) onError?.(error);
    },
  );
  return () => {
    if (!active) return;
    active = false;
    off();
  };
}

export function followReportConfig(update: (value: Events["errorReports:changed"]) => void) {
  return followState("errorReports:changed", () => ipc("errorReports:config"), update);
}
