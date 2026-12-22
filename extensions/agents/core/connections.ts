import type { ConnectionProvider } from "@otter/runtime/connections/registry";
import * as Effect from "effect/Effect";
import { getProviderSettings } from "./settings.ts";
import { gatewayAuthenticated, runnable, settingsOf } from "./providers.ts";
import type { AgentType } from "@otter/contracts/agent-provider";

// Pairing stays in each gateway's settings form. Reading the inventory never opens a
// socket, starts a provider or asks the keychain for the gateway's credentials.
export function gatewayConnectionProvider({
  kind,
  displayName,
}: Pick<AgentType, "kind" | "displayName">): ConnectionProvider {
  return {
    id: kind,
    title: displayName,
    source: "agent",
    resources: ["agent"],
    list: () =>
      Effect.map(getProviderSettings, (all) =>
        runnable(all)
          .filter(({ entry }) => entry.kind === kind)
          .map(({ entry, type }) => {
            const signedIn = gatewayAuthenticated(entry.id);
            return {
              id: entry.id,
              label: entry.name,
              signedIn,
              resources: [
                {
                  kind: "agent",
                  granted: signedIn,
                  enabled: settingsOf(type, entry).enabled,
                  needs: [],
                },
              ],
            };
          }),
      ),
  };
}
