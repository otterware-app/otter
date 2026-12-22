import * as Effect from "effect/Effect";
import { resourceEnabled, type AccountResource } from "@otter/runtime/connections/resources";
import { captureMailbox, listAccounts } from "@otter/runtime/connections/account-store";
import { isSignedIn } from "@otter/runtime/connections/sign-in-state";
import { linkedAccountIds } from "@otter/runtime/connections/linked-accounts";
import { realtime } from "@otter/runtime/identity/realtime";
import { logger } from "@otter/runtime/logger";
import { hasTable } from "@otter/runtime/sqlite";
import { background } from "@otter/runtime/background";
import { attempt } from "@otter/runtime/effects";
import { refreshMailProfiles, refreshSignatures } from "./accounts/signatures.ts";
import { findProvider } from "./providers/index.ts";
import { cachedMessage, cachedThread, fetchMessage } from "./queries.ts";
import {
  getAttachmentData,
  hasCachedAttachment,
  pruneAttachmentCache,
} from "./storage/attachment-cache.ts";
import { removeAccountData } from "./storage/mail-store.ts";
import { removeAccountSchedules } from "./sync/mail-schedule.ts";
import {
  forgetAccount,
  pauseMailbox,
  setPushedAccounts,
  syncAccount,
  syncAll,
} from "./sync/mail-sync.ts";
import { updateDockBadge } from "./sync/notifier.ts";
import { mailAvailable, mailEnabled } from "./visibility.ts";
import { mailActivity } from "./activity.ts";

const refreshPush = Effect.fn("Mail.watch")(function* (pushTopic: string) {
  if (!mailAvailable()) return;
  const owner = captureMailbox();
  const linked = linkedAccountIds();
  const accounts = yield* attempt(listAccounts);
  if (!owner.current()) return;
  const pushed = yield* Effect.forEach(
    accounts,
    (account) =>
      Effect.gen(function* () {
        const watch = findProvider(account)?.watchViaRelay;
        if (
          !owner.current() ||
          !watch ||
          account.sharedVia ||
          !linked.has(account.email.toLowerCase()) ||
          !isSignedIn(account) ||
          !resourceEnabled(account, "mail")
        )
          return;
        const session = mailActivity(account.id);
        const active = yield* Effect.result(watch(account.id, pushTopic));
        if (!session.current()) return;
        if (active._tag === "Failure")
          logger.failure("otter-account", "Couldn't watch mailbox", active.failure);
        else if (active.success) return session;
      }),
    { concurrency: 4 },
  );
  if (owner.current() && realtime().state === "live")
    setPushedAccounts(pushed.flatMap((session) => (session?.current() ? [session.accountId] : [])));
});

export const mailResource: AccountResource = {
  available: mailAvailable,
  invitations: {
    cachedMessage,
    cachedThread,
    fetchMessage: (...message) => Effect.runPromise(fetchMessage(...message)),
    getAttachmentData: (...file) => Effect.runPromise(getAttachmentData(...file)),
    hasCachedAttachment: (...file) => Effect.runPromise(hasCachedAttachment(...file)),
  },
  enabled: mailEnabled,
  onPush: (email) =>
    Effect.runPromise(
      Effect.gen(function* () {
        if (!mailAvailable()) return;
        if (!email) return yield* syncAll({ force: true, trigger: "push" });
        const owner = captureMailbox();
        const accounts = yield* attempt(listAccounts);
        if (!owner.current()) return;
        const account = accounts.find((a) => a.email.toLowerCase() === email.toLowerCase());
        if (account && resourceEnabled(account, "mail"))
          syncAccount(account.id, { force: true, trigger: "push" });
      }),
    ),
  onRelayRefresh: refreshPush,
  onRelayOffline: () => setPushedAccounts([]),
  onSignIn: (account, check) =>
    Effect.gen(function* () {
      syncAccount(account.id, { force: true });
      if (account.sharedVia) return;
      if (account.provider === "outlook")
        yield* background("Mail.profiles", refreshMailProfiles(check));
      else yield* background("Mail.signatures", refreshSignatures(check));
    }),
  onGrantLost: pauseMailbox,
  stop: (id) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const provider = findProvider(id);
        removeAccountSchedules(id);
        yield* forgetAccount(id);
        if (provider?.removeAccount) yield* provider.removeAccount(id);
      }),
    ),
  removeData: (id, running) =>
    Effect.runPromise(
      Effect.gen(function* () {
        if (!running) {
          if (hasTable("mail_schedule")) removeAccountSchedules(id, false);
          if (!hasTable("messages")) return;
        }
        removeAccountData(id);
        if (running) updateDockBadge();
        yield* pruneAttachmentCache;
      }),
    ),
};
