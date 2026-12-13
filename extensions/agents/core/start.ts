import * as Effect from "effect/Effect";
import * as FiberHandle from "effect/FiberHandle";
import { getOtterUser, onOtterAccountChange } from "@otter/runtime/identity/otter-account";
import { onShutdown, subscribe, supervised } from "@otter/runtime/background";
import { attempt } from "@otter/runtime/effects";
import { chatsApi } from "./chat-operations.ts";
import { followChats } from "./chats.ts";
import { importLocalAgentData } from "./local-import.ts";
import { agentOperations } from "./operations.ts";
import { followProviders, shutdownProviders } from "./providers.ts";
import { cancelToolApprovals } from "./tools/index.ts";

const follow = Effect.gen(function* () {
  yield* onShutdown(shutdownProviders);
  yield* onShutdown(cancelToolApprovals);
  yield* subscribe(() => onOtterAccountChange(() => cancelToolApprovals()));
  yield* followProviders;
  yield* subscribe(followChats);
});

const start = Effect.gen(function* () {
  const replace = yield* FiberHandle.makeRuntime<never>();
  const load = supervised("Agents.import", attempt(importLocalAgentData));
  yield* subscribe(() => onOtterAccountChange(() => replace(getOtterUser() ? load : Effect.void)));
  replace(load);
});

export const openAgents = Effect.gen(function* () {
  const operations = yield* agentOperations;
  return { operations, chats: chatsApi, follow, start };
});
