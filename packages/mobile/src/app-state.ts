import { AppState } from "react-native";

/** The user is here while the app is active, in front. */
export function onPresence(listener: (active: boolean) => void): () => void {
  listener(AppState.currentState === "active");
  const subscription = AppState.addEventListener("change", (state) => listener(state === "active"));
  return () => subscription.remove();
}

export function onResume(listener: () => void): () => void {
  let last = AppState.currentState;
  const subscription = AppState.addEventListener("change", (state) => {
    if (state === "active" && last !== "active") listener();
    last = state;
  });
  return () => subscription.remove();
}
