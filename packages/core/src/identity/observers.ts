import { backendCache } from "../runtime/cache.ts";
import { logger } from "../runtime/logger.ts";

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
        logger.failure("otter-account", "Account observer failed", error, { event });
      }
    }
  }
  return { subscribe, notify };
}
