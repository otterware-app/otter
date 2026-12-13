import { otterState } from "./session.ts";
import * as Effect from "effect/Effect";
import { attempt, evaluate, type Operations } from "../runtime/effects.ts";
import type { AccountOperations } from "@otter/contracts/operations";
import { type NotificationConnection, type PutPushDeviceRequest } from "@otter/contracts/relay";
import { SignInCancelledError } from "./google.ts";
import { platform } from "../runtime/platform.ts";
import { getAccount } from "../mail/accounts/account-store.ts";
import { getImapPassword } from "../mail/accounts/imap-passwords.ts";
import { isSignedIn } from "../mail/providers/index.ts";
import {
  cancelSignIn,
  deleteOtterAccount,
  getOtterUser,
  listDevices,
  relayRequest,
  signIn,
  signInRedirect,
  signOut,
  signOutDevice,
} from "./otter-account.ts";

/** Where the relay sends the browser after background-notification consent: "native" opens the phone app. */
const RETURN_TO = { desktop: "desktop", web: "web", mobile: "native" } as const;

export const identity: Operations<AccountOperations> = {
  getState: () => evaluate(() => otterState()),

  setMailPushDevice: (params) =>
    Effect.gen(function* () {
      const p = params as
        | { userId?: unknown; device?: Partial<PutPushDeviceRequest> | null }
        | undefined;
      const user = getOtterUser();
      if (!user || p?.userId !== user.id)
        return yield* Effect.fail(new Error("The Otter account changed."));
      if (p.device === null)
        return yield* attempt(() => relayRequest<void>("DELETE", "/v1/push/device"));
      const { token, topic, environment, mode, mailboxes } = p.device ?? {};
      if (
        typeof token !== "string" ||
        !/^(?:[a-f\d]{2}){1,256}$/i.test(token) ||
        (topic !== "dev.otterware.mail" && topic !== "dev.otterware.mail.dev") ||
        (environment !== "sandbox" && environment !== "production") ||
        (mode !== "off" && mode !== "inbox" && mode !== "all") ||
        !Array.isArray(mailboxes) ||
        !mailboxes.every((email) => typeof email === "string")
      )
        return yield* Effect.fail(new Error("Invalid APNs device."));
      return yield* attempt(() =>
        relayRequest<void>("PUT", "/v1/push/device", {
          token,
          topic,
          environment,
          mode,
          mailboxes,
        } satisfies PutPushDeviceRequest),
      );
    }),

  setAgentPushDevice: (params) =>
    Effect.gen(function* () {
      const p = params as
        | { userId?: unknown; device?: Partial<PutPushDeviceRequest> | null }
        | undefined;
      const user = getOtterUser();
      if (!user || p?.userId !== user.id)
        return yield* Effect.fail(new Error("The Otter account changed."));
      const device = p.device;
      if (device === null)
        return yield* attempt(() => relayRequest<void>("DELETE", "/v1/push/device"));
      const { token, topic, environment } = device ?? {};
      if (
        typeof token !== "string" ||
        !/^(?:[a-f\d]{2}){1,256}$/i.test(token) ||
        typeof topic !== "string" ||
        !topic ||
        (environment !== "sandbox" && environment !== "production")
      )
        return yield* Effect.fail(new Error("Invalid APNs device."));
      return yield* attempt(() =>
        relayRequest<void>("PUT", "/v1/push/device", {
          token,
          topic,
          environment,
          mode: "all",
          mailboxes: [],
        } satisfies PutPushDeviceRequest),
      );
    }),

  notificationConnections: () =>
    Effect.gen(function* () {
      if (!getOtterUser())
        return { connections: [], providers: { gmail: false, outlook: false, imap: false } };
      return yield* attempt(() =>
        relayRequest<{
          connections: NotificationConnection[];
          providers: Record<string, boolean>;
        }>("GET", "/v1/notification-connections"),
      );
    }),

  connectNotifications: (params) =>
    Effect.gen(function* () {
      const { accountId } = params as { accountId: string };
      const account = yield* attempt(() => getAccount(accountId));
      if (!account || !getOtterUser())
        return yield* Effect.fail(new Error("Sign in to your Otter account first."));
      if (!isSignedIn(account))
        return yield* Effect.fail(new Error("Sign in to this mailbox first."));
      if (account.provider === "imap") {
        const password = getImapPassword(accountId);
        if (!password || !account.imap)
          return yield* Effect.fail(new Error("Reconnect this IMAP mailbox first."));
        yield* attempt(() =>
          relayRequest("PUT", "/v1/notification-connections/imap", {
            email: account.email,
            password,
            settings: account.imap,
          }),
        );
        return { connected: true as const };
      }
      return yield* attempt(() =>
        relayRequest<{ url: string }>("POST", "/v1/notification-connections/authorize", {
          email: account.email,
          returnTo: RETURN_TO[platform().kind],
        }),
      );
    }),

  disconnectNotifications: (params) =>
    Effect.gen(function* () {
      const { accountId } = params as { accountId: string };
      const account = yield* attempt(() => getAccount(accountId));
      if (!account) return;
      yield* attempt(() =>
        relayRequest("DELETE", "/v1/notification-connections/" + encodeURIComponent(account.email)),
      );
    }),

  signIn: (params) =>
    Effect.gen(function* () {
      const google = platform().google;
      if (!google.signInForIdToken) {
        const callback = typeof params?.callbackURL === "string" ? params.callbackURL : "";
        return { redirectTo: yield* attempt(() => signInRedirect(callback)) };
      }
      const authorize = google.signInForIdToken.bind(google);
      yield* attempt(() => signIn(authorize));
      return otterState();
    }).pipe(
      Effect.catch((error) =>
        error instanceof SignInCancelledError ? Effect.succeed(null) : Effect.fail(error),
      ),
    ),

  cancelSignIn: () => evaluate(cancelSignIn),

  signOut: () =>
    Effect.gen(function* () {
      yield* attempt(() => signOut());
      return otterState();
    }),

  listDevices: () => attempt(() => listDevices()),

  signOutDevice: (params) =>
    Effect.gen(function* () {
      const token = (params as { token?: unknown } | undefined)?.token;
      if (typeof token !== "string")
        return yield* Effect.fail(new Error('Invalid parameter: "token".'));
      yield* attempt(() => signOutDevice(token));
    }),

  deleteAccount: () =>
    Effect.gen(function* () {
      yield* attempt(() => deleteOtterAccount());
      return otterState();
    }),
};
