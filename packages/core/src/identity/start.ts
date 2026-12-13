import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { onShutdown, supervised } from "../runtime/background.ts";
import { attempt } from "../runtime/effects.ts";
import { Host } from "../runtime/host.ts";
import { runs } from "../runtime/modules.ts";
import {
  keepDeviceId,
  openAccountSync,
  restoreAgentOutbox,
  selectAccountData,
} from "./account-sync.ts";
import { connections } from "./connection-operations.ts";
import { identity } from "./operations.ts";
import { forgetSession, getOtterUser, loadOtterAccount } from "./otter-account.ts";
import { followIdentity } from "./session.ts";

export type AccountImport = {
  existingDeviceId?: string;
  existingAgentOutbox?: (userId: string) => Promise<string | null>;
};

const openIdentity = Effect.fn("Identity.open")(function* (options: AccountImport) {
  const host = yield* Host;
  yield* onShutdown(forgetSession);
  yield* onShutdown(openAccountSync());
  if (options.existingDeviceId) keepDeviceId(options.existingDeviceId);
  yield* Effect.uninterruptible(attempt(() => loadOtterAccount(selectAccountData)));

  const { setMailPushDevice, setAgentPushDevice, ...common } = identity;
  const mobile = host.kind === "mobile";
  const operations = {
    ...common,
    ...(mobile ? { setAgentPushDevice } : {}),
    ...(mobile && runs("mail") ? { setMailPushDevice } : {}),
  };

  const restore = Effect.gen(function* () {
    const user = getOtterUser();
    const outbox = options.existingAgentOutbox;
    if (user && outbox)
      yield* supervised(
        "Agents.restoreOutbox",
        attempt(() => restoreAgentOutbox(user.id, outbox)),
      );
  });
  return { operations, connections, restore, follow: followIdentity };
});

export const Identity =
  Context.Service<Effect.Success<ReturnType<typeof openIdentity>>>("otter/Identity");
export const identityLayer = (options: AccountImport) =>
  Layer.effect(Identity, openIdentity(options));
