import { background } from "../../runtime/background.ts";
import * as Effect from "effect/Effect";
import { attempt, evaluate, RequestOrigin, type Operations } from "../../runtime/effects.ts";
import type { MailOperations } from "@otter/contracts/mail-operations";
import { removeAccountSchedules } from "../sync/mail-schedule.ts";
import { forgetCalendarAccount } from "../../calendar/calendar-sync.ts";
import { GMAIL_CAPABILITIES } from "@otter/contracts";
import { ALIAS_PICTURES_MAX, isMailboxPicture } from "@otter/contracts/relay";
import { SignInCancelledError } from "../../identity/google.ts";
import { broadcast } from "../../runtime/events.ts";
import { platform } from "../../runtime/platform.ts";
import { capabilitiesOf, findProvider, isSignedIn } from "../providers/index.ts";
import {
  getAccount,
  keepsSendAsOnDevice,
  listAccounts,
  providerKindOf,
  removeAccount as storeRemoveAccount,
  servicesToAsk,
  setGrantedServices,
  updateAccount as storeUpdateAccount,
} from "../accounts/account-store.ts";
import { deleteImapPassword } from "../accounts/imap-passwords.ts";
import { pruneAttachmentCache } from "../storage/attachment-cache.ts";
import * as mailStore from "../storage/mail-store.ts";
import { forgetLiveCursors } from "../sync/live-paging.ts";
import * as mailSync from "../sync/mail-sync.ts";
import { accountAdded, accountEdited, accountRemoved } from "../../identity/linked-accounts.ts";
import { getSenderAvatar } from "../storage/avatar-store.ts";
import { updateDockBadge } from "../sync/notifier.ts";
import { refreshProfiles } from "../accounts/google-profile.ts";
import { forgetRefusals } from "../../identity/connections.ts";
import {
  refreshSignatures,
  saveAliasMailboxes,
  saveSendAs,
  saveSignature,
} from "../accounts/signatures.ts";
import { suggestSendAs } from "../accounts/send-as-suggestions.ts";
import { asNumber, asString, assertString, requiredString } from "./input.ts";

export async function removeLocalAccount(accountId: string): Promise<void> {
  removeAccountSchedules(accountId);
  forgetLiveCursors(accountId);
  forgetCalendarAccount(accountId);
  await mailSync.forgetAccount(accountId);
  await findProvider(accountId)?.removeAccount(accountId);
  if (providerKindOf(accountId) === "imap") await deleteImapPassword(accountId);
  await storeRemoveAccount(accountId);
  mailStore.removeAccountData(accountId);
  updateDockBadge();
  await pruneAttachmentCache();
}

export const accounts = {
  listAccounts: () =>
    Effect.gen(function* () {
      const accounts = yield* attempt(() => listAccounts());
      return accounts.map((account) => ({
        ...account,
        capabilities: capabilitiesOf(account) ?? GMAIL_CAPABILITIES,
        ...(isSignedIn(account) ? {} : { signedOut: true }),
      }));
    }),

  addAccount: (p) =>
    Effect.gen(function* () {
      const email = asString(p?.email);
      const origin = yield* RequestOrigin;
      const services = yield* attempt(() => servicesToAsk(email, p?.services));
      const signedIn = yield* attempt(() =>
        platform().google.addAccount(email, services, origin),
      ).pipe(
        Effect.catch((error) =>
          error instanceof SignInCancelledError ? Effect.succeed(null) : Effect.fail(error),
        ),
      );
      if (!signedIn) return null;
      const granted = yield* attempt(() =>
        setGrantedServices(signedIn.id, services, signedIn.granted),
      );
      const account = { ...granted, capabilities: signedIn.capabilities };
      forgetRefusals(account.id);
      mailSync.syncAccount(account.id, { force: true });
      yield* background("Identity.addMailbox", accountAdded(account));
      yield* background(
        "Mail.signatures",
        attempt(() => refreshSignatures()),
      );
      broadcast("gmail:accounts-changed");
      return account;
    }),

  refreshSignatures: () =>
    Effect.gen(function* () {
      yield* background(
        "Mail.signatures",
        attempt(() => refreshSignatures()),
      );
      yield* background(
        "Mail.profiles",
        attempt(() => refreshProfiles()),
      );
    }),

  cancelAddAccount: () =>
    evaluate(() => {
      platform().google.cancelSignIn();
      platform().microsoft?.cancelSignIn();
    }),

  removeAccount: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredString(p?.accountId, "accountId");
      const account = yield* attempt(() => getAccount(accountId));
      yield* attempt(() => removeLocalAccount(accountId));
      if (account) yield* background("Identity.removeMailbox", accountRemoved(account.email));
      return { ok: true as const };
    }),

  updateAccount: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredString(p?.accountId, "accountId");
      const displayName = asString(p?.displayName);
      const color = asString(p?.color);
      const signature = asString(p?.signature);
      // "" removes it.
      const customPicture = asString(p?.customPicture);
      if (customPicture && !isMailboxPicture(customPicture)) {
        return yield* Effect.fail(new Error("That picture is too large, or isn't an image."));
      }
      // { address, picture }: one alias mailbox's; "" removes it.
      const aliasPicture = p?.aliasPicture as { address?: unknown; picture?: unknown } | undefined;
      let aliasPictures: Record<string, string> | undefined;
      if (aliasPicture) {
        const address = (yield* requiredString(
          aliasPicture.address,
          "aliasPicture.address",
        )).toLowerCase();
        const picture = asString(aliasPicture.picture) ?? "";
        if (picture && !isMailboxPicture(picture)) {
          return yield* Effect.fail(new Error("That picture is too large, or isn't an image."));
        }
        const { [address]: _, ...others } =
          (yield* attempt(() => getAccount(accountId)))?.aliasPictures ?? {};
        aliasPictures = picture ? { ...others, [address]: picture } : others;
        if (Object.keys(aliasPictures).length > ALIAS_PICTURES_MAX) {
          return yield* Effect.fail(
            new Error(`Up to ${ALIAS_PICTURES_MAX} addresses of a mailbox can have a picture.`),
          );
        }
      }
      let updated = yield* attempt(() =>
        storeUpdateAccount(accountId, {
          displayName,
          color,
          customPicture,
          aliasPictures,
        }),
      );
      if (signature !== undefined)
        updated = yield* attempt(() => saveSignature(updated, signature));
      const sendAs = p?.sendAs;
      if (Array.isArray(sendAs)) updated = yield* attempt(() => saveSendAs(updated, sendAs));
      if (Array.isArray(p?.aliasMailboxes)) {
        updated = yield* attempt(() => saveAliasMailboxes(updated, p.aliasMailboxes));
      }
      broadcast("gmail:accounts-changed");
      const edited = Object.entries({ displayName, color, customPicture, aliasPictures })
        .filter(([, value]) => value !== undefined)
        .map(([field]) => field as "displayName" | "color" | "customPicture" | "aliasPictures");
      if (edited.length > 0)
        yield* background(
          "Identity.editMailbox",
          attempt(() => accountEdited(updated, edited)),
        );
      updateDockBadge();
      return updated;
    }),

  suggestSendAs: (p) =>
    Effect.gen(function* () {
      const account = yield* attempt(() => getAccount(assertString(p?.accountId, "accountId")));
      if (!account || !keepsSendAsOnDevice(account)) return [];
      return suggestSendAs(
        [account.email, ...(account.sendAs ?? [])],
        mailStore.getAddressEvidence(account.id),
      );
    }),

  getSenderAvatar: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredString(p?.accountId, "accountId");
      const email = yield* requiredString(p?.email, "email");
      const dataUrl = yield* attempt(() => getSenderAvatar(accountId, email));
      return { dataUrl };
    }),

  suggestContacts: (p) =>
    evaluate(() => {
      const q = assertString(p?.q, "q");
      const limit = Math.min(Math.max(asNumber(p?.limit) ?? 8, 1), 20);
      return mailStore.suggestContacts(q, limit);
    }),

  syncAccount: (p) =>
    evaluate(() => {
      const accountId = assertString(p?.accountId, "accountId");
      mailSync.syncAccount(accountId, { force: true });
      return mailSync.getSyncStatus(accountId);
    }),

  getSyncStatus: (p) =>
    evaluate(() => {
      const accountId = assertString(p?.accountId, "accountId");
      return mailSync.getSyncStatus(accountId);
    }),
} satisfies Partial<Operations<MailOperations>>;
