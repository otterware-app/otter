import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";

const MIN_INTERVAL = 700;
const MAX_WAIT = 60_000;

export function manualSync(
  accountIds: readonly string[],
  dispatch: (id: string) => Promise<unknown>,
  now = Date.now,
) {
  let request: AbortController | null = null;
  let lastStart = -Infinity;
  let syncing = false;
  let waiting = false;

  return {
    status(anySyncing: boolean) {
      syncing = anySyncing;
      if (!syncing) waiting = false;
      // The sync-started broadcast can reach the renderer just after the request replies.
      else if (now() - lastStart < MIN_INTERVAL) waiting = true;
    },
    async start() {
      const started = now();
      const elapsed = started - lastStart;
      if (elapsed < MIN_INTERVAL || ((request || waiting) && elapsed < MAX_WAIT)) return;
      request?.abort();
      lastStart = started;
      const controller = new AbortController();
      request = controller;
      const submit = Effect.forEach(
        accountIds,
        (id) => Effect.ignore(attempt(() => dispatch(id))),
        { concurrency: 4, discard: true },
      );
      await Effect.runPromiseExit(submit, { signal: controller.signal });
      if (controller.signal.aborted) return;
      request = null;
      // Busy and idle are reported by the existing account queries.
      waiting = syncing;
    },
    dispose() {
      request?.abort();
      request = null;
      waiting = false;
      lastStart = -Infinity;
    },
  };
}
