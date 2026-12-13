import { background } from "../../runtime/background.ts";
import * as Effect from "effect/Effect";
import { attempt, RequestOrigin, type Operations } from "../../runtime/effects.ts";
import type { MailOperations } from "@otter/contracts/mail-operations";
import { OUTLOOK_CAPABILITIES } from "@otter/contracts";
import { SignInCancelledError } from "../../identity/google.ts";
import { broadcast } from "../../runtime/events.ts";
import { platform, type MicrosoftSignIn } from "../../runtime/platform.ts";
import * as accountStore from "../accounts/account-store.ts";
import { refreshProfiles } from "../accounts/google-profile.ts";
import { accountAdded, recordOf } from "../../identity/linked-accounts.ts";
import * as mailSync from "../sync/mail-sync.ts";
import { forgetRefusals } from "../../identity/connections.ts";
import type { MailAccount } from "@otter/contracts/mail-model";

const addOutlookAccount = Effect.fn("Mail.addOutlook")(function* (
  params?: Parameters<MailOperations["addOutlookAccount"]>[0],
) {
  const auth = platform().microsoft;
  if (!auth || !(yield* attempt(() => auth.available())))
    return yield* Effect.fail(new Error("This app can't sign in to Outlook."));
  const email = typeof params?.email === "string" ? params.email : undefined;
  const services = yield* attempt(() => accountStore.servicesToAsk(email, params?.services));
  const origin = yield* RequestOrigin;
  const result = yield* Effect.result(attempt(() => auth.addAccount(email, services, origin)));
  if (result._tag === "Failure") {
    if (result.failure instanceof SignInCancelledError) return null;
    return yield* Effect.fail(result.failure);
  }
  return yield* saveOutlookAccount(result.success, services);
});

export const saveOutlookAccount = Effect.fn("Mail.saveOutlook")(function* (
  signIn: MicrosoftSignIn,
  services?: MailAccount["services"],
) {
  const auth = platform().microsoft!;
  const existing = yield* attempt(() => accountStore.getAccount(signIn.email));
  if (existing && existing.provider !== "outlook") {
    yield* attempt(() => auth.removeTokens(signIn.email));
    return yield* Effect.fail(new Error(`${signIn.email} is already added.`));
  }
  const account: MailAccount = {
    ...existing,
    id: signIn.email,
    email: signIn.email,
    name: existing?.name && existing.name !== existing.email ? existing.name : signIn.name,
    provider: "outlook",
    signature: existing?.signature ?? recordOf(signIn.email)?.signature,
  };
  yield* attempt(() => accountStore.addAccount(account));
  const saved = yield* attempt(() =>
    accountStore.setGrantedServices(account.id, services, signIn.granted),
  );
  forgetRefusals(account.id);
  mailSync.syncAccount(account.id, { force: true });
  yield* background("Identity.addMailbox", accountAdded(saved));
  yield* background(
    "Mail.profiles",
    attempt(() => refreshProfiles()),
  );
  broadcast("gmail:accounts-changed");
  return { ...saved, capabilities: OUTLOOK_CAPABILITIES };
});

export const outlookAccountsOperations = {
  addOutlookAccount,
  mailProviders: () =>
    Effect.gen(function* () {
      const auth = platform().microsoft;
      return { outlook: auth ? yield* attempt(() => auth.available()) : false };
    }),
} satisfies Partial<Operations<MailOperations>>;
