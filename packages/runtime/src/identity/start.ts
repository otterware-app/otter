import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { onShutdown } from "../background.ts";
import { attempt } from "../effects.ts";
import { Host } from "../host.ts";
import { runs } from "../modules.ts";
import { keepDeviceId, openAccountSync, selectAccountData } from "./account-sync.ts";
import type { ReadOutbox } from "./outbox-import.ts";
import { openConnections } from "../connections/start.ts";
import { connections } from "../connections/operations.ts";
import { identity } from "./operations.ts";
import { forgetSession, loadOtterAccount } from "./otter-account.ts";
import { followIdentity } from "./session.ts";

export type AccountImport = {
  existingDeviceId?: string;
  existingAgentOutbox?: ReadOutbox;
};

const openIdentity = Effect.fn("Identity.open")(function* (options: AccountImport) {
  const host = yield* Host;
  yield* onShutdown(forgetSession);
  yield* onShutdown(openAccountSync(options.existingAgentOutbox));
  if (options.existingDeviceId) keepDeviceId(options.existingDeviceId);
  yield* Effect.uninterruptible(attempt(() => loadOtterAccount(selectAccountData)));

  yield* openConnections;
  const { setMailPushDevice, setAgentPushDevice, ...common } = identity;
  const mobile = host.kind === "mobile";
  const operations = {
    ...common,
    ...(mobile ? { setAgentPushDevice } : {}),
    ...(mobile && runs("mail") ? { setMailPushDevice } : {}),
  };

  return { operations, connections, follow: followIdentity };
});

export const Identity =
  Context.Service<Effect.Success<ReturnType<typeof openIdentity>>>("otter/Identity");
export const identityLayer = (options: AccountImport) =>
  Layer.effect(Identity, openIdentity(options));
