import * as Effect from "effect/Effect";
import * as FiberHandle from "effect/FiberHandle";
import * as FiberSet from "effect/FiberSet";
import * as Queue from "effect/Queue";

import { OTTER_ACCOUNT_STATE_CHANNEL, type OtterAccountState } from "@otter/contracts";
import type { RelayEvent } from "@otter/contracts/relay";
import { agentDelivered } from "../agents/sessions.ts";
import { calendarPushed, syncDueCalendars } from "../calendar/calendar-sync.ts";
import { grantsService, listAccounts } from "../mail/accounts/account-store.ts";
import { removeLocalAccount } from "../mail/operations/accounts.ts";
import { findProvider, isSignedIn } from "../mail/providers/index.ts";
import { setPushedAccounts, syncAccount, syncAllAccounts } from "../mail/sync/mail-sync.ts";
import { followPreferences } from "../preferences/preferences.ts";
import { onShutdown, periodic, subscribe, supervised } from "../runtime/background.ts";
import { attempt } from "../runtime/effects.ts";
import { broadcast } from "../runtime/events.ts";
import { logger } from "../runtime/logger.ts";
import { runs } from "../runtime/modules.ts";
import { platform } from "../runtime/platform.ts";
import { CHATS_CHANGED, accountDataId, onArrived, syncAccountData } from "./account-sync.ts";
import {
  followMailboxes,
  forgetLinked,
  linkedAccountIds,
  linkMailboxes,
} from "./linked-accounts.ts";
import {
  driveChanged,
  getOtterAccountFlags,
  getOtterUser,
  onOtterAccountChange,
  onOtterAccountFlagsChange,
  refreshOtterAccount,
} from "./otter-account.ts";
import { realtime } from "./realtime.ts";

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
  const { pushTopic } = yield* attempt(refreshOtterAccount);
  if (!runs("mail")) return;
  yield* linkMailboxes();
  const linked = linkedAccountIds();
  const accounts = yield* attempt(listAccounts);
  const pushed = yield* Effect.forEach(
    accounts,
    (account) =>
      Effect.gen(function* () {
        const watch = findProvider(account)?.watchViaRelay;
        if (
          !watch ||
          !linked.has(account.email.toLowerCase()) ||
          !isSignedIn(account) ||
          !grantsService(account, "mail")
        )
          return;
        const active = yield* Effect.result(attempt(() => watch(account.id, pushTopic)));
        if (active._tag === "Failure")
          logger.failure("otter-account", "Couldn't watch mailbox", active.failure);
        else if (active.success) return account.id;
      }),
    { concurrency: 4 },
  );
  setPushedAccounts(pushed.filter((id) => id !== undefined));
});

const handleEvent = Effect.fn("Identity.event")(function* (event: RelayEvent) {
  switch (event.type) {
    case "drive":
      return driveChanged();
    case "agent-sync":
      return yield* attempt(() => syncAccountData());
    case "agent": {
      const session =
        event.pointer.kind === "message" ? (event.pointer.sessionKey ?? undefined) : undefined;
      return yield* attempt(() => agentDelivered(session));
    }
    case "calendar":
      if (runs("calendar")) yield* attempt(() => calendarPushed(event.email));
      return;
    case "mail": {
      if (!runs("mail")) return;
      const accounts = yield* attempt(listAccounts);
      const account = accounts.find((a) => a.email.toLowerCase() === event.email.toLowerCase());
      if (account) syncAccount(account.id, { force: true, trigger: "push" });
    }
  }
});

const signedIn = Effect.scoped(
  Effect.gen(function* () {
    const run = yield* FiberSet.makeRuntime();
    yield* subscribe(() =>
      onArrived("pref", () => run(supervised("Preferences.follow", followPreferences))),
    );
    if (runs("mail"))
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
    const syncData = supervised(
      "Identity.sync",
      attempt(() => syncAccountData()),
    );
    if (platform().kind === "mobile") run(syncData);
    realtime().start({
      onConnected: () => {
        requestRefresh();
        run(syncData);
        driveChanged();
        if (runs("mail"))
          run(
            supervised(
              "Mail.push",
              attempt(() => syncAllAccounts({ force: true, trigger: "push" })),
            ),
          );
        if (runs("calendar"))
          run(
            supervised(
              "Calendar.push",
              attempt(() => syncDueCalendars("push")),
            ),
          );
      },
      onEvent: (event) => {
        if (event.type === "accounts") requestRefresh();
        else run(supervised("Identity.event", handleEvent(event)));
      },
      onStateChange: (state) => {
        if (state !== "live" && runs("mail")) setPushedAccounts([]);
        publishState();
      },
      onRefused: () => run(attempt(refreshOtterAccount).pipe(Effect.ignore)),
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
  if (runs("mail")) {
    setPushedAccounts([]);
    forgetLinked();
  }
}

export const followIdentity = Effect.gen(function* () {
  yield* onShutdown(stop);
  const replace = yield* FiberHandle.makeRuntime<never>();
  const start = () => replace(supervised("Identity.session", signedIn));
  yield* subscribe(() =>
    onOtterAccountChange(() => {
      replace(Effect.void);
      stop();
      broadcast(CHATS_CHANGED, { ids: [] });
      if (getOtterUser()) start();
      publishState();
    }),
  );
  yield* subscribe(() => onOtterAccountFlagsChange(publishState));
  if (getOtterUser()) start();
});
