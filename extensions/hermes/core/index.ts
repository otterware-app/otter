import * as Effect from "effect/Effect";
import {
  background,
  evaluate,
  extensionAgent,
  gatewayConnectionProvider,
  logger,
  providersState,
  type CoreExtension,
  type ExtensionOperations,
} from "@otter/core/extension-kit";
import type { HermesCalls } from "../shared/operations.ts";
import { hermesClient } from "./http.ts";
import { manifest } from "../manifest.ts";
import {
  fetchHermesModels,
  hermesAgent,
  normalizeHermesBaseUrl,
  probeHermesSessions,
} from "./hermes.ts";

const str = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

const operations = {
  "agent:connectHermes": (params) =>
    Effect.gen(function* () {
      const agent = str(params?.agent);
      const baseUrl = str(params?.baseUrl);
      const apiKey = str(params?.apiKey);
      if (!agent) return yield* Effect.fail(new Error("Which agent to connect is missing."));
      if (!baseUrl || !apiKey)
        return yield* Effect.fail(new Error("Base URL and API key are both required."));
      const connection = yield* extensionAgent(agent, hermesAgent);
      const base = yield* evaluate(() => normalizeHermesBaseUrl(baseUrl));
      const ready = yield* hermesClient(base, apiKey);
      const [models, sessions] = yield* Effect.all(
        [
          connection.run(() => fetchHermesModels(ready)),
          connection.run(() => probeHermesSessions(ready)),
        ],
        { concurrency: 2 },
      );
      yield* connection.save(
        { baseUrl: base, agentModel: models[0] || "hermes-agent", sessions },
        { key: apiKey },
      );
      logger.info("agent", "Hermes connected", { sessions });
      yield* background("Hermes.refresh", Effect.suspend(connection.refresh));
      return yield* connection.run(() => providersState(false));
    }),
} satisfies ExtensionOperations<HermesCalls>;

export default {
  manifest,
  accountOperations: operations,
  activate({ registerAgent, registerConnectionProvider }) {
    registerAgent(hermesAgent);
    registerConnectionProvider(gatewayConnectionProvider(hermesAgent));
  },
} satisfies CoreExtension;
