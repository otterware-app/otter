import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import { attempt } from "@otter/runtime/effects";
import { demoAgents } from "@otter/contracts/demo";

import type { Core } from "../index.ts";
import { logger } from "@otter/runtime/logger";
import { syncAccountData } from "@otter/runtime/identity/account-sync";
import { addAgent } from "@otter/extension-agents/core/providers";
import { getProviderSettings } from "@otter/extension-agents/core/settings";

const readAgents = S.decodeUnknownEffect(S.fromJsonString(demoAgents));
export function addDemoAgents(core: Core, json: string): Promise<void> {
  return Effect.runPromise(
    Effect.gen(function* () {
      const agents = yield* readAgents(json);
      if (!agents.openclaw && !agents.hermes) return;
      yield* syncAccountData();
      const connections = [
        ["openclaw", "agent:connectOpenClaw", agents.openclaw],
        ["hermes", "agent:connectHermes", agents.hermes],
      ] as const;
      for (const [kind, channel, params] of connections) {
        if (!params) continue;
        const added = (yield* getProviderSettings).agents.find((a) => a.kind === kind);
        const settings = added?.settings as { url?: unknown; baseUrl?: unknown } | undefined;
        if (
          "url" in params
            ? settings?.url === params.url
            : settings?.baseUrl === `${params.baseUrl}/v1`
        )
          continue;
        const id = added?.id ?? (yield* addAgent(kind)).id;
        const outcome = yield* attempt(() => core.call(channel, { ...params, agent: id }));
        if ("error" in outcome) logger.warn("demo", `Couldn't connect ${kind}: ${outcome.error}`);
        else logger.info("demo", `Connected ${kind}`);
      }
    }),
  );
}
