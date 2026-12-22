import { undisturbed } from "@otter/runtime/sql-client";
import * as Option from "effect/Option";
import * as S from "effect/Schema";
import { turnedOffMailboxes } from "../visibility.ts";
import { readFor, captureMailActivity } from "../activity.ts";
import { platform } from "@otter/runtime/platform";
import { background } from "@otter/runtime/background";
import * as Effect from "effect/Effect";
import { attempt, evaluate, type Operations } from "@otter/runtime/effects";
import type { MailOperations } from "@otter/contracts/mail-operations";
import { accountViews } from "@otter/runtime/connections/account-view";
import { ALIAS_PICTURES_MAX, isMailboxPicture } from "@otter/contracts/relay";
import { cancelSignIn, removeConnection, signIn } from "@otter/runtime/connections/accounts";
import { broadcast } from "@otter/runtime/events";
import {
  assertMailboxActive,
  captureMailbox,
  getAccount,
  keepsSendAsOnDevice,
  updateAccount as storeUpdateAccount,
} from "@otter/runtime/connections/account-store";
import * as mailStore from "../storage/mail-store.ts";
import * as mailSync from "../sync/mail-sync.ts";
import { accountEdited } from "@otter/runtime/connections/linked-accounts";
import { getSenderAvatar } from "../storage/avatar-store.ts";
import { updateDockBadge } from "../sync/notifier.ts";
import {
  refreshMailProfiles,
  refreshSignatures,
  saveAliasMailboxes,
  saveSendAs,
  saveSignature,
} from "../accounts/signatures.ts";
import { suggestSendAs } from "../accounts/send-as-suggestions.ts";
import { asNumber, asString, requiredMailbox, requiredString } from "./input.ts";

const pictureInput = S.Struct({ address: S.optional(S.Unknown), picture: S.optional(S.Unknown) });
const readPictureInput = S.decodeUnknownOption(pictureInput);

export const accounts = {
  listAccounts: accountViews,
  addAccount: (p) => signIn("google", p),
  addOutlookAccount: (p) => signIn("microsoft", p),
  mailProviders: () =>
    Effect.gen(function* () {
      const { microsoft } = platform();
      return { outlook: microsoft ? yield* attempt(() => microsoft.available()) : false };
    }),
  cancelAddAccount: cancelSignIn,
  removeAccount: (p) => removeConnection(p?.accountId).pipe(Effect.as({ ok: true })),

  refreshSignatures: () =>
    Effect.gen(function* () {
      const owner = captureMailbox();
      yield* background(
        "Mail.signatures",
        Effect.suspend(() => (owner.current() ? refreshSignatures() : Effect.void)),
      );
      yield* background(
        "Mail.profiles",
        Effect.suspend(() => (owner.current() ? refreshMailProfiles() : Effect.void)),
      );
    }),

  updateAccount: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredString(p?.accountId, "accountId");
      yield* evaluate(() => assertMailboxActive(accountId));
      const owner = captureMailbox(accountId);
      const displayName = asString(p?.displayName);
      const color = asString(p?.color);
      const signature = asString(p?.signature);
      if (signature !== undefined || Array.isArray(p?.sendAs) || Array.isArray(p?.aliasMailboxes))
        yield* requiredMailbox(accountId);
      // "" removes it.
      const customPicture = asString(p?.customPicture);
      if (customPicture && !isMailboxPicture(customPicture)) {
        return yield* Effect.fail(new Error("That picture is too large, or isn't an image."));
      }
      // { address, picture }: one alias mailbox's; "" removes it.
      const aliasPicture =
        p?.aliasPicture && (Option.getOrUndefined(readPictureInput(p.aliasPicture)) ?? {});
      let aliasEdit: { address: string; picture: string } | undefined;
      if (aliasPicture) {
        const address = (yield* requiredString(
          aliasPicture.address,
          "aliasPicture.address",
        )).toLowerCase();
        const picture = asString(aliasPicture.picture) ?? "";
        if (picture && !isMailboxPicture(picture)) {
          return yield* Effect.fail(new Error("That picture is too large, or isn't an image."));
        }
        aliasEdit = { address, picture };
      }
      let updated = yield* Effect.uninterruptible(
        storeUpdateAccount(
          accountId,
          (current) => {
            const patch = { displayName, color, customPicture };
            if (!aliasEdit) return patch;
            const { address, picture } = aliasEdit;
            const { [address]: _, ...others } = current.aliasPictures ?? {};
            const aliasPictures = picture ? { ...others, [address]: picture } : others;
            if (Object.keys(aliasPictures).length > ALIAS_PICTURES_MAX)
              throw new Error(
                `Up to ${ALIAS_PICTURES_MAX} addresses of a mailbox can have a picture.`,
              );
            return { ...patch, aliasPictures };
          },
          owner.assertActive,
        ),
      );
      if (signature !== undefined)
        updated = yield* saveSignature(updated, signature, owner.assertActive);
      const sendAs = p?.sendAs;
      if (Array.isArray(sendAs)) updated = yield* saveSendAs(updated, sendAs, owner.assertActive);
      if (Array.isArray(p?.aliasMailboxes)) {
        updated = yield* saveAliasMailboxes(updated, p.aliasMailboxes, owner.assertActive);
      }
      yield* evaluate(owner.assertActive);
      broadcast("gmail:accounts-changed");
      const edited = Object.entries({ displayName, color, customPicture, aliasPictures: aliasEdit })
        .filter(([, value]) => value !== undefined)
        .map(([field]) => field as "displayName" | "color" | "customPicture" | "aliasPictures");
      if (edited.length > 0)
        yield* background(
          "Identity.editMailbox",
          Effect.suspend(() =>
            owner.current() ? Effect.uninterruptible(accountEdited(updated, edited)) : Effect.void,
          ),
        );
      yield* evaluate(owner.assertActive);
      yield* updateDockBadge();
      return updated;
    }),

  suggestSendAs: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const owner = captureMailActivity(accountId)!;
      const account = yield* getAccount(accountId);
      yield* evaluate(owner.assertActive);
      if (!account || !keepsSendAsOnDevice(account)) return [];
      return suggestSendAs(
        [account.email, ...(account.sendAs ?? [])],
        yield* readFor(owner, mailStore.getAddressEvidence(account.id)),
      );
    }),

  getSenderAvatar: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const email = yield* requiredString(p?.email, "email");
      const owner = captureMailActivity(accountId)!;
      const avatar = yield* getSenderAvatar(accountId, email);
      yield* evaluate(owner.assertActive);
      return avatar;
    }),

  suggestContacts: (p) =>
    undisturbed(
      Effect.gen(function* () {
        const q = yield* requiredString(p?.q, "q");
        const limit = Math.min(Math.max(asNumber(p?.limit) ?? 8, 1), 20);
        return yield* mailStore.suggestContacts(q, limit, [...turnedOffMailboxes()]);
      }),
    ),

  syncAccount: (p) =>
    undisturbed(
      Effect.gen(function* () {
        const accountId = yield* requiredMailbox(p?.accountId);
        mailSync.syncAccount(accountId, { force: true });
        return yield* mailSync.getSyncStatus(accountId);
      }),
    ),

  getSyncStatus: (p) =>
    undisturbed(
      Effect.gen(function* () {
        const accountId = yield* requiredMailbox(p?.accountId);
        return yield* mailSync.getSyncStatus(accountId);
      }),
    ),
} satisfies Partial<Operations<MailOperations>>;
