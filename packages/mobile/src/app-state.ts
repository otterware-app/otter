import { bindCallback } from "@otter/runtime/scope";
import { AppState } from "react-native";

/** The user is here while the app is active, in front. */
export function onPresence(listener: (active: boolean) => void): () => void {
  const report = bindCallback(listener);
  report(AppState.currentState === "active");
  const subscription = AppState.addEventListener("change", (state) => report(state === "active"));
  return () => subscription.remove();
}

export function onResume(listener: () => void): () => void {
  const resume = bindCallback(listener);
  let last = AppState.currentState;
  const subscription = AppState.addEventListener("change", (state) => {
    if (state === "active" && last !== "active") resume();
    last = state;
  });
  return () => subscription.remove();
}
