import * as Effect from "effect/Effect";
import {
  ACCOUNT_SERVICES,
  parseServices,
  GMAIL_CAPABILITIES,
  OUTLOOK_CAPABILITIES,
  type ConnectionOptions,
  type ResourceKind,
} from "@otter/contracts";
import type { MailAccount } from "@otter/contracts/mail-model";
import type { SignInCancelledError } from "../identity/google.ts";
import { background } from "../background.ts";
import { attempt, evaluate, RequestOrigin } from "../effects.ts";
import { broadcast } from "../events.ts";
import { platform, type MicrosoftSignIn } from "../platform.ts";
import { runs } from "../modules.ts";
import * as store from "./account-store.ts";
import { forgetRefusals } from "./access.ts";
import { forgetGraph } from "./graph.ts";
import { deleteImapPassword } from "./imap-passwords.ts";
import { accountAdded, accountRemoved, recordOf } from "./linked-accounts.ts";
import { removeResourceData, resourceEnabled, resourceFor } from "./resources.ts";
import { mailboxSession, closeMailboxEffect } from "./session.ts";
import { forgetSyncHealth } from "./sync-health.ts";

function changed() {
  broadcast("gmail:accounts-changed");
  broadcast("connections:changed");
}

const signedIn = Effect.fn("Connections.signedIn")(function* (
  account: MailAccount,
  assertActive: () => void,
) {
  yield* evaluate(assertActive);
  forgetRefusals(account.id);
  // Retire only the resource that lost its grant. Others can share the same sign-in.
  for (const kind of ACCOUNT_SERVICES)
    if (!store.grantsService(account, kind)) resourceFor(kind)?.onGrantLost?.(account.id);
  for (const mailbox of store.sharedWith(account.id)) {
    const mail = resourceFor("mail");
    if (mail && resourceEnabled(mailbox, "mail")) yield* mail.onSignIn(mailbox, assertActive);
    else mail?.onGrantLost?.(mailbox.id);
  }
  const owner = store.captureMailbox(account.id);
  yield* background("Identity.addMailbox", accountAdded(account));
  for (const kind of ACCOUNT_SERVICES) {
    yield* evaluate(owner.assertActive);
    const resource = resourceFor(kind);
    if (resource && resourceEnabled(account, kind))
      yield* resource.onSignIn(account, owner.assertActive);
  }
  yield* evaluate(owner.assertActive);
  changed();
  return account;
});

export const saveOutlookAccount = Effect.fn("Connections.saveMicrosoft")(function* (
  signIn: MicrosoftSignIn,
  services?: ResourceKind[],
  assertActive = store.captureMailbox(signIn.email).assertActive,
) {
  const saved = yield* store.commitAuthorizationEffect(
    signIn.email,
    assertActive,
    Effect.gen(function* () {
      const existing = yield* store.getAccountEffect(signIn.email);
      yield* evaluate(() => assertActive());
      if (existing && (existing.provider !== "outlook" || existing.sharedVia)) {
        yield* attempt(() => platform().microsoft?.removeTokens(signIn.email) ?? Promise.resolve());
        return yield* Effect.fail(new Error(`${signIn.email} is already added.`));
      }
      const account = store.grantedAccount(
        {
          ...existing,
          id: signIn.email,
          email: signIn.email,
          name: existing?.name && existing.name !== existing.email ? existing.name : signIn.name,
          provider: "outlook",
          sharedMail: signIn.sharedMail,
          signature: existing?.signature ?? recordOf(signIn.email)?.signature,
        },
        services,
        signIn.granted,
      );
      yield* store.addAccountEffect(account, assertActive);
      return account;
    }),
  );
  return yield* signedIn({ ...saved, capabilities: OUTLOOK_CAPABILITIES }, assertActive);
});

export const signIn = Effect.fn("Connections.signIn")(
  function* (
    provider: "google" | "microsoft",
    options?: ConnectionOptions,
  ): Effect.fn.Return<MailAccount, Error | SignInCancelledError> {
    const email = typeof options?.email === "string" ? options.email : undefined;
    const check = store.captureAuthorization(email);
    const origin = yield* RequestOrigin;
    const available = ACCOUNT_SERVICES.filter(
      (kind) => resourceFor(kind)?.available() ?? runs(kind),
    );
    if (!available.length)
      return yield* Effect.fail(new Error("Enable Mail or Calendar before signing in."));
    const chosen = parseServices(options?.services);
    const unavailable = chosen?.filter((kind) => !available.includes(kind));
    if (unavailable?.length) {
      const existing = email && (yield* store.getAccountEffect(email.toLowerCase()));
      if (!existing || unavailable.some((kind) => !store.grantsService(existing, kind)))
        return yield* Effect.fail(new Error("Choose a service available on this device."));
    }
    const requested = chosen ?? (available.length === 1 ? available : undefined);
    const services = yield* store.servicesToAsk(email, requested);
    yield* evaluate(() => check());
    if (provider === "microsoft") {
      const auth = platform().microsoft;
      if (!auth || !(yield* attempt(() => auth.available())))
        return yield* Effect.fail(new Error("This app can't sign in to Outlook."));
      yield* evaluate(() => check());
      const existing = email ? yield* store.getAccountEffect(email.toLowerCase()) : null;
      if (existing?.sharedVia)
        return yield* Effect.fail(new Error("Sign in with the account that shared this mailbox."));
      const sharedMail =
        existing?.sharedMail === "directory"
          ? "directory"
          : (options?.sharedMail ?? existing?.sharedMail);
      yield* evaluate(() => check());
      const result = yield* attempt(() => auth.addAccount(email, services, origin, sharedMail));
      const assertActive = () => check(result.email);
      yield* evaluate(assertActive);
      return yield* saveOutlookAccount(result, services, assertActive);
    }
    const result = yield* attempt(() => platform().google.addAccount(email, services, origin));
    const assertActive = () => check(result.id);
    yield* evaluate(assertActive);
    const saved = yield* store.setGrantedServices(
      result.id,
      services,
      result.granted,
      assertActive,
    );
    return yield* signedIn(
      { ...saved, capabilities: result.capabilities ?? GMAIL_CAPABILITIES },
      assertActive,
    );
  },
  Effect.catchTag("SignInCancelledError", () => Effect.succeed(null)),
);

export function removeLocalAccountEffect(
  accountId: string,
  check?: () => void,
): Effect.Effect<void, Error> {
  const owner = store.captureMailbox();
  const previous = mailboxSession(accountId);
  const assertActive = () => {
    owner.assertActive();
    check?.();
  };
  return store.commitAuthorizationEffect(
    accountId,
    assertActive,
    Effect.gen(function* () {
      yield* evaluate(() => previous.assertActive());
      for (const mailbox of store.sharedWith(accountId)) {
        yield* removeLocalAccountEffect(mailbox.id, assertActive);
        yield* evaluate(() => assertActive());
      }
      const kind = store.providerKindOf(accountId);
      forgetRefusals(accountId);
      forgetSyncHealth(accountId);
      for (const service of ACCOUNT_SERVICES) {
        yield* attempt(() => Promise.resolve(resourceFor(service)?.stop(accountId)));
        yield* evaluate(() => assertActive());
      }
      yield* closeMailboxEffect(accountId);
      yield* evaluate(() => assertActive());
      if (kind === "imap") yield* deleteImapPassword(accountId);
      else if (kind === "outlook") {
        forgetGraph(accountId);
        if (!store.sharedMailbox(accountId))
          yield* attempt(() => platform().microsoft?.removeTokens(accountId) ?? Promise.resolve());
      } else yield* attempt(() => platform().google.removeTokens(accountId));
      yield* evaluate(() => assertActive());
      for (const service of ACCOUNT_SERVICES) {
        yield* evaluate(() => assertActive());
        yield* attempt(() => Promise.resolve(removeResourceData(service, accountId)));
      }
      yield* evaluate(() => assertActive());
      yield* store.removeAccountEffect(accountId, assertActive);
    }),
  );
}

export const removeConnection = Effect.fn("Connections.remove")(function* (accountId: string) {
  if (typeof accountId !== "string" || !accountId)
    return yield* Effect.fail(new Error("accountId is required."));
  const owner = store.captureMailbox();
  const mailbox = mailboxSession(accountId);
  const account = yield* store.getAccountEffect(accountId);
  yield* evaluate(owner.assertActive);
  yield* evaluate(mailbox.assertActive);
  if (!account) return;
  yield* removeLocalAccountEffect(accountId, owner.assertActive);
  yield* evaluate(owner.assertActive);
  if (!account.sharedVia)
    yield* background("Identity.removeMailbox", accountRemoved(account.email));
  changed();
});

export const cancelSignIn = () =>
  evaluate(() => {
    platform().google.cancelSignIn();
    platform().microsoft?.cancelSignIn();
  });
export const removeLocalAccount = (...args: Parameters<typeof removeLocalAccountEffect>) =>
  Effect.runPromise(removeLocalAccountEffect(...args));
