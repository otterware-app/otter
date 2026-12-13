import { useChats } from "@otter/extension-agents/client/chat-store";
import { useFocusEffect } from "expo-router";
import { useCallback, useRef } from "react";

/** A return to this screen or a new sign-in always starts a new session. */
export function useScreenFocus() {
  const owner = useChats((s) => s.owner);
  const focus = useRef<AbortSignal | null>(null);
  useFocusEffect(
    useCallback(() => {
      if (!owner || owner !== useChats.getState().owner) return;
      const controller = new AbortController();
      focus.current = controller.signal;
      const leave = () => {
        controller.abort();
        focus.current = null;
      };
      // A native completion can arrive before React cleans up the old account's tree.
      const off = useChats.subscribe((state) => {
        if (state.owner !== owner) leave();
      });
      return () => {
        off();
        leave();
      };
    }, [owner]),
  );
  return focus;
}
