import type { QueryClient } from "@tanstack/react-query";

/** Each client subscribes once, from its first observer through its last. */
export function shareQuerySubscription(start: (client: QueryClient) => () => void) {
  const active = new WeakMap<QueryClient, { count: number; stop: () => void }>();
  return (client: QueryClient) => {
    let subscription = active.get(client);
    if (!subscription) {
      subscription = { count: 0, stop: start(client) };
      active.set(client, subscription);
    }
    subscription.count++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--subscription.count) return;
      active.delete(client);
      subscription.stop();
    };
  };
}
