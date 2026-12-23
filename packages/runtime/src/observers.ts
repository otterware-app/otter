import { backendState } from "./scope.ts";
import { logger } from "./logger.ts";

export function observers<T = void>(event: string) {
  const subscribers = backendState(() => new Set<(value: T) => void>());
  function subscribe(listener: (value: T) => void) {
    const listeners = subscribers.current();
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }
  function notify(value: T) {
    for (const listener of subscribers.current()) {
      try {
        listener(value);
      } catch (error) {
        logger.failure("runtime", "Observer failed", error, { event });
      }
    }
  }
  return { subscribe, notify };
}

export const toolChanges = observers("available agent tools");
