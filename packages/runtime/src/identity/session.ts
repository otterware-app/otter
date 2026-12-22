import * as Effect from "effect/Effect";
import * as FiberHandle from "effect/FiberHandle";
import * as FiberSet from "effect/FiberSet";
import * as Queue from "effect/Queue";

import { OTTER_ACCOUNT_STATE_CHANNEL, type OtterAccountState } from "@otter/contracts";

import { activeResources, resourceFor } from "../connections/resources.ts";
import { removeLocalAccount } from "../connections/accounts.ts";
import { followPreferences } from "../preferences/preferences.ts";
import { periodic, subscribe, supervised } from "../background.ts";
import { broadcast } from "../events.ts";
import { runs } from "../modules.ts";
import { platform } from "../platform.ts";
import { CHATS_CHANGED, accountDataId, onArrived, syncAccountData } from "./account-sync.ts";
import { followMailboxes, forgetLinked, linkMailboxes } from "../connections/linked-accounts.ts";
import {
  driveChanged,
  getOtterAccountFlags,
  getOtterUser,
  onOtterAccountChange,
  onOtterAccountFlagsChange,
  refreshOtterAccount,
} from "./otter-account.ts";
import { realtime, type RealtimeEvent } from "./realtime.ts";

const REFRESH_EVERY_MS = 60 * 60_000;

export function otterState(): OtterAccountState {
  const user = getOtterUser();
  const { flags, entitlements } = getOtterAccountFlags();
  return {
    user: user && { id: user.id, email: user.email, name: user.name, picture: user.picture },
    realtime: realtime().state,
    accountDataId: accountDataId(),
    ...(user && { flags, entitlements: [...entitlements] }),
  };
}

const publishState = () => broadcast(OTTER_ACCOUNT_STATE_CHANNEL, otterState());

const refresh = Effect.fn("Identity.refresh")(function* () {
  const { pushTopic } = yield* refreshOtterAccount();
  if (!runs("mail") && !runs("calendar")) return;
  yield* linkMailboxes();
  for (const resource of activeResources())
    if (resource.onRelayRefresh) yield* resource.onRelayRefresh(pushTopic);
});

type AgentDelivery = (sessionKey?: string) => Effect.Effect<void, Error>;

const handleEvent = Effect.fn("Identity.event")(function* (
  event: RealtimeEvent,
  agentDelivered: AgentDelivery,
) {
  switch (event.type) {
    case "drive":
      return driveChanged();
    case "agent-sync":
      return yield* syncAccountData();
    case "agent": {
      const session =
        event.pointer.kind === "message" ? (event.pointer.sessionKey ?? undefined) : undefined;
      return yield* agentDelivered(session);
    }
    case "calendar":
    case "mail": {
      const resource = resourceFor(event.type);
      if (resource) yield* resource.onPush(event.email);
    }
  }
});

const signedIn = (agentDelivered: AgentDelivery) =>
  Effect.scoped(
    Effect.gen(function* () {
      const run = yield* FiberSet.makeRuntime();
      yield* subscribe(() =>
        onArrived("pref", () => run(supervised("Preferences.follow", followPreferences))),
      );
      if (runs("mail") || runs("calendar"))
        yield* subscribe(() =>
          onArrived("mailbox", () =>
            run(supervised("Identity.mailboxes", followMailboxes(removeLocalAccount))),
          ),
        );

      // One pending refresh covers every accounts event that arrived during the last one.
      const updates = yield* Queue.dropping<void>(1);
      function requestRefresh() {
        Queue.offerUnsafe(updates, undefined);
      }
      yield* Effect.forkScoped(
        Effect.forever(
          Queue.take(updates).pipe(Effect.andThen(supervised("Identity.refresh", refresh()))),
        ),
      );
      const syncData = supervised("Identity.sync", syncAccountData());
      if (platform().kind === "mobile") run(syncData);
      realtime().start({
        onConnected: () => {
          requestRefresh();
          run(syncData);
          driveChanged();
          for (const resource of activeResources())
            run(supervised("Connections.push", resource.onPush()));
        },
        onEvent: (event) => {
          if (event.type === "accounts") requestRefresh();
          else run(supervised("Identity.event", handleEvent(event, agentDelivered)));
        },
        onStateChange: (state) => {
          if (state !== "live")
            for (const resource of activeResources()) resource.onRelayOffline?.();
          publishState();
        },
        onRefused: () => run(refreshOtterAccount().pipe(Effect.ignore)),
      });
      const update = Effect.sync(() => {
        if (realtime().state === "live") requestRefresh();
      });
      yield* periodic("Identity.check", REFRESH_EVERY_MS, update).pipe(
        Effect.delay(REFRESH_EVERY_MS),
      );
    }),
  );

function stop() {
  realtime().stop();
  for (const resource of activeResources()) resource.onRelayOffline?.();
}

const forgetMailboxes = Effect.suspend(() =>
  runs("mail") || runs("calendar") ? forgetLinked : Effect.void,
).pipe(Effect.ignore({ log: "Error" }));

export const followIdentity = Effect.fn("Identity.follow")(function* (
  agentDelivered: AgentDelivery,
) {
  yield* Effect.addFinalizer(() => Effect.andThen(Effect.sync(stop), forgetMailboxes));
  const replace = yield* FiberHandle.makeRuntime<never>();
  const start = supervised("Identity.session", signedIn(agentDelivered));
  yield* subscribe(() =>
    onOtterAccountChange(() => {
      stop();
      replace(getOtterUser() ? Effect.andThen(forgetMailboxes, start) : forgetMailboxes);
      broadcast(CHATS_CHANGED, { ids: [] });
      publishState();
    }),
  );
  yield* subscribe(() => onOtterAccountFlagsChange(publishState));
  if (getOtterUser()) replace(start);
});
