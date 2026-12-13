import { focusManager, QueryClient } from "@tanstack/react-query";

import { onPresence } from "./app-state.ts";

export function phoneQueryClient(): QueryClient {
  focusManager.setEventListener(onPresence);
  return new QueryClient();
}
