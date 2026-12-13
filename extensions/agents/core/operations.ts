import type { AgentOperations } from "@otter/contracts/agent-operations";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import { supervised } from "@otter/runtime/background";
import { attempt, type Operations } from "@otter/runtime/effects";
import { agentChannels, deleteAgentChannel, makeAgentChannel } from "./channels.ts";
import * as providers from "./providers.ts";
import { attachmentOperations } from "./operations/attachments.ts";
import { browserOperations } from "./operations/browser.ts";
import { command, providerOf, required, signal } from "./operations/input.ts";
import { notificationOperations } from "./operations/notifications.ts";
import { scheduledOperations } from "./operations/scheduled.ts";
import { sessionOperations } from "./operations/sessions.ts";
import { turnOperations } from "./operations/turns.ts";

export const agentOperations = Effect.gen(function* () {
  const notifications = yield* notificationOperations;
  const turns = yield* turnOperations;
  const run = yield* FiberSet.makeRuntime();
  const operations: Operations<AgentOperations> = {
    providers: () => attempt(() => providers.providersState()),
    refreshProviders: (p) =>
      signal(() => {
        const ids = p?.provider === undefined ? undefined : [providerOf(p)];
        run(supervised("Agents.refresh", providers.refreshProviders(ids)));
      }),
    updateSettings: (p) => attempt(() => providers.updateProviderSettings(p ?? {})),
    add: (p) => attempt(() => providers.addAgent(required(p?.kind, "Choose a kind of agent."))),
    remove: (p) => attempt(() => providers.removeAgent(providerOf(p))),

    channels: () => attempt(() => agentChannels()),
    makeChannel: (p) => attempt(() => makeAgentChannel(required(p?.label, "A label is required."))),
    deleteChannel: (p) =>
      command(() => deleteAgentChannel(required(p?.id, "A channel is required."))),

    ...turns,
    ...notifications,
    ...attachmentOperations,
    ...sessionOperations,
    ...browserOperations,
    ...scheduledOperations,
  };
  return operations;
});
