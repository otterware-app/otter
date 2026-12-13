import { backendCache } from "./cache.ts";
import { logger } from "./logger.ts";

export function observers<T = void>(event: string) {
  const subscribers = backendCache(() => new Set<(value: T) => void>());
  function subscribe(listener: (value: T) => void) {
    const listeners = subscribers();
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }
  function notify(value: T) {
    for (const listener of subscribers()) {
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
