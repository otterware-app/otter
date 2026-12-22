import { z } from "zod";
import { attempt, evaluate } from "../effects.ts";
import * as Effect from "effect/Effect";
import { broadcast } from "../events.ts";
import { logger } from "../logger.ts";
import { platform } from "../platform.ts";
import { isSignedIn } from "./sign-in-state.ts";
import { readProfile as microsoftProfile } from "./microsoft-profile.ts";
import { captureMailbox, editAccountEffect, listSignInsEffect } from "./account-store.ts";
import { accountEditedEffect } from "./linked-accounts.ts";
import type { MailAccount } from "@otter/contracts/mail-model";

const USERINFO_URL = "https://www.googleapis.com/oauth2/v3/userinfo";
const FETCH_TIMEOUT_MS = 10_000;

const googleProfile = Effect.fnUntraced(function* (
  account: MailAccount,
  assertActive: () => void,
): Effect.fn.Return<{ name?: string; picture?: string }, Error> {
  const token = yield* attempt(() => platform().google.getAccessToken(account.id));
  yield* evaluate(() => assertActive());
  return yield* Effect.gen(function* () {
    const signal = yield* Effect.abortSignal;
    const response = yield* attempt(() =>
      fetch(USERINFO_URL, { headers: { Authorization: `Bearer ${token}` }, signal }),
    );
    if (!response.ok) return {};
    const value: unknown = yield* attempt(() => response.json());
    const field = z.string().optional().catch(undefined);
    return z.object({ name: field, picture: field }).safeParse(value).data ?? {};
  }).pipe(Effect.scoped, Effect.timeout(FETCH_TIMEOUT_MS));
});

const refreshProfile = Effect.fnUntraced(function* (
  account: MailAccount,
  assertActive: () => void,
): Effect.fn.Return<boolean, Error> {
  const { name, picture } =
    account.provider === "outlook"
      ? yield* microsoftProfile(account.id, assertActive)
      : yield* googleProfile(account, assertActive);
  yield* evaluate(() => assertActive());
  const newName = name && name !== account.name ? name : undefined;
  const newPicture = picture && picture !== account.picture ? picture : undefined;
  if (!newName && !newPicture) return false;
  let updated = account;
  const edited: ("name" | "picture")[] = [];
  const changed = yield* editAccountEffect(
    account.id,
    (current) => {
      updated = { ...current };
      if (newName && current.name === account.name) {
        updated.name = newName;
        edited.push("name");
      }
      if (newPicture && current.picture === account.picture) {
        updated.picture = newPicture;
        edited.push("picture");
      }
      return updated;
    },
    assertActive,
  );
  if (!changed) return false;
  yield* evaluate(() => assertActive());
  yield* accountEditedEffect(updated, edited);
  return true;
});

const refreshProfilesEffect = Effect.fnUntraced(function* (
  check?: () => void,
  capture: (id: string) => ReturnType<typeof captureMailbox> | undefined = captureMailbox,
): Effect.fn.Return<void, Error> {
  yield* evaluate(() => check?.());
  const owner = captureMailbox();
  const accounts = yield* listSignInsEffect();
  if (!owner.current()) return;
  const targets = accounts.map((account) => ({ account, mailbox: capture(account.id) }));
  let changed = false;
  for (const { account, mailbox } of targets) {
    if (!mailbox?.current() || account.provider === "imap" || !isSignedIn(account)) continue;
    const result = yield* Effect.result(refreshProfile(account, mailbox.assertActive));
    if (result._tag === "Success") changed = result.success || changed;
    else if (mailbox.current())
      logger.info(
        "google-profile",
        `Couldn't read ${account.email}'s profile: ${String(result.failure)}`,
      );
  }
  if (changed && owner.current()) broadcast("gmail:accounts-changed");
});
export const refreshProfiles = (...args: Parameters<typeof refreshProfilesEffect>) =>
  Effect.runPromise(refreshProfilesEffect(...args));
