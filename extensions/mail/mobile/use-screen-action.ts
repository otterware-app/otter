import { useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";

type Action = (stillHere: () => boolean) => Promise<void>;

// A route can lose focus and come back while an earlier action finishes. Only the original
// visit may dismiss a screen or follow a link, even when the component stayed mounted.
export function screenActions() {
  let visit: object | undefined;
  let running = false;
  function capture() {
    const owner = visit;
    return () => owner !== undefined && owner === visit;
  }
  return {
    capture,
    focus() {
      const current = {};
      visit = current;
      return () => {
        if (visit === current) visit = undefined;
      };
    },
    async run(work: Action) {
      const stillHere = capture();
      if (running || !stillHere()) return;
      running = true;
      try {
        await work(stillHere);
      } finally {
        running = false;
      }
    },
  };
}

export function useScreenAction<Name extends string = string>() {
  const [actions] = useState(screenActions);
  const [busy, setBusy] = useState<Name | null>(null);
  useFocusEffect(actions.focus);
  const run = useCallback(
    (name: Name, work: Action) =>
      actions.run(async (stillHere) => {
        setBusy(name);
        try {
          await work(stillHere);
        } finally {
          setBusy(null);
        }
      }),
    [actions],
  );
  return { busy, run, capture: actions.capture };
}
