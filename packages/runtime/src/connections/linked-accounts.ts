import * as Clock from "effect/Clock";
import { Google, Microsoft } from "../services.ts";
import { isSignedOut } from "@otter/contracts/failures";
import { readableItems } from "@otter/shared/schema";
import * as Option from "effect/Option";
import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import { backendState } from "../scope.ts";
import { AccountChanged, captureAccount } from "../account-copy.ts";
import { ACCOUNT_SERVICES, type ImapSettings, type ResourceKind } from "@otter/contracts";
import { mailboxKey, type MailboxFields, type MailboxRecord } from "@otter/contracts/agent-sync";
import type { PutAccountRequest } from "@otter/contracts/relay";

import { logger } from "../logger.ts";
import { broadcast } from "../events.ts";
import { runs } from "../modules.ts";
import * as accountStore from "./account-store.ts";
import { keepsSendAsOnDevice, keepsSignatureOnDevice } from "./account-store.ts";
import { isSignedIn } from "./sign-in-state.ts";
import { getKv, setKv } from "./state.ts";
import { undisturbed } from "../sql-client.ts";
import { entries, entry, mutate } from "../identity/account-sync.ts";
import { getImapPassword, setAsideImapPassword } from "./imap-passwords.ts";
import { getOtterUser, relayRequest } from "../identity/otter-account.ts";
import type { MailAccount } from "@otter/contracts/mail-model";

const key = (email: string) => email.toLowerCase();

// Kept whole: a newer Otter may have saved more with it.
const named = S.is(S.Struct({ email: S.String }));
const storedMailbox = S.declare((value): value is MailboxRecord => named(value));

export const recordOf = (email: string) => entry(mailboxKey(email), storedMailbox);

export function shared(account: MailAccount): MailboxFields {
  const fields: MailboxFields = {
    provider: account.provider ?? "gmail",
    imap: account.imap,
    // Every service named, unlike the account's absent: a record without any is from before.
    services: account.services ?? [...ACCOUNT_SERVICES],
    name: account.name,
    picture: account.picture?.startsWith("data:") ? undefined : account.picture,
    displayName: account.displayName,
    color: account.color,
    customPicture: account.customPicture,
    aliasPictures: account.aliasPictures,
    ...(keepsSignatureOnDevice(account) && { signature: account.signature }),
    ...(keepsSendAsOnDevice(account) && {
      sendAs: account.sendAs,
      aliasMailboxes: account.aliasMailboxes,
    }),
  };
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  ) as MailboxFields;
}

const grantOf = (record: MailboxRecord): ResourceKind[] | undefined =>
  record.services && ACCOUNT_SERVICES.every((s) => record.services!.includes(s))
    ? undefined
    : record.services;

export function accountFromRecord(record: MailboxRecord): MailAccount {
  const { addedAt: _, provider, name, services: __, ...fields } = record;
  const services = grantOf(record);
  return {
    ...fields,
    id: key(record.email),
    name: name ?? record.email,
    ...(provider !== "gmail" && { provider }),
    ...(services && { services }),
  };
}

const sameServers = (a: ImapSettings, b: ImapSettings) =>
  a.imap.host.toLowerCase() === b.imap.host.toLowerCase() &&
  a.smtp.host.toLowerCase() === b.smtp.host.toLowerCase();

export function followed(here: MailAccount, record: MailboxRecord, signedIn: boolean): MailAccount {
  const next: MailAccount = { ...here };
  const take = <K extends keyof MailAccount>(field: K, value: MailAccount[K] | undefined) => {
    if (value === undefined) delete next[field];
    else next[field] = value;
  };
  take("displayName", record.displayName);
  take("color", record.color);
  take("customPicture", record.customPicture);
  take("aliasPictures", record.aliasPictures);
  if (!signedIn || here.imap) {
    if (record.name) next.name = record.name;
    if (record.picture) next.picture = record.picture;
  }
  if (keepsSignatureOnDevice(here)) take("signature", record.signature);
  if (keepsSendAsOnDevice(here)) {
    take("sendAs", record.sendAs);
    take("aliasMailboxes", record.aliasMailboxes);
  }
  if (!signedIn) take("services", grantOf(record));
  return next;
}

const LINKED_KEY = "otter:linkedAccounts";
const readLinkedIds = S.decodeUnknownOption(S.fromJsonString(readableItems(S.String)));

export const linkedAccountIds = Effect.map(
  getKv(LINKED_KEY),
  (saved) => new Set(Option.getOrElse(readLinkedIds(saved), () => [])),
);

const writeLinked = (emails: Iterable<string>) =>
  setKv(LINKED_KEY, JSON.stringify([...new Set([...emails].map(key))]));

export const forgetLinked = setKv(LINKED_KEY, "");

const PROVIDERS = "?providers=gmail,imap,outlook";
const accountRoute = (email: string) =>
  `/v1/accounts/${encodeURIComponent(key(email))}${PROVIDERS}`;

export const linkRequest = Effect.fnUntraced(function* (
  account: MailAccount,
  idToken: (accountId: string) => Effect.Effect<string, Error>,
): Effect.fn.Return<PutAccountRequest, Error> {
  if (account.provider === "imap") return { provider: "imap", imap: account.imap };
  if (account.provider === "outlook")
    return { provider: "outlook", idToken: yield* idToken(account.id) };
  return { idToken: yield* idToken(account.id) };
});

const link = Effect.fn("Identity.linkMailbox")(function* (account: MailAccount) {
  const owner = getOtterUser();
  if (!owner) return;
  const body = yield* linkRequest(account, (id) =>
    Effect.gen(function* () {
      const auth = account.provider === "outlook" ? yield* Microsoft : yield* Google;
      if (!auth) return yield* Effect.fail(new Error("This app can't sign in to Outlook."));
      return yield* auth.getIdToken(id);
    }),
  );
  if (owner !== getOtterUser()) return;
  yield* relayRequest("PUT", accountRoute(account.email), body);
});

// Background fibers can start after a sign-out or a new login. Capture at the call site.
function mailboxOwner() {
  const user = getOtterUser();
  const active = captureAccount();
  const current = () => !!user && user === getOtterUser() && active();
  return {
    current,
    assertActive() {
      if (!current()) throw new AccountChanged();
    },
  };
}

export function accountAdded(account: MailAccount) {
  return addMailbox(account, mailboxOwner());
}

const addMailbox = Effect.fn("Identity.mailboxAdded")(function* (
  account: MailAccount,
  owner: MailboxOwner,
) {
  if (!owner.current()) return;
  const email = key(account.email);
  yield* mutate([
    {
      op: "mailbox.add",
      mailbox: { ...shared(account), email, addedAt: yield* Clock.currentTimeMillis },
    },
  ]);
  if (!owner.current()) return;
  const result = yield* Effect.result(link(account));
  if (!owner.current()) return;
  if (result._tag === "Failure")
    logger.failure("linked-accounts", "Couldn't link mailbox", result.failure);
  else yield* writeLinked([...(yield* linkedAccountIds), account.email]);
}, undisturbed);

export function accountRemoved(email: string) {
  return removeMailbox(email, mailboxOwner());
}

const removeMailbox = Effect.fn("Identity.mailboxRemoved")(function* (
  email: string,
  owner: MailboxOwner,
) {
  if (!owner.current()) return;
  yield* mutate([{ op: "mailbox.remove", email: key(email) }]);
  if (!owner.current()) return;
  const result = yield* Effect.result(relayRequest("DELETE", accountRoute(email)));
  if (!owner.current()) return;
  if (result._tag === "Failure") {
    logger.failure("linked-accounts", "Couldn't unlink mailbox", result.failure);
    return;
  }
  const linked = yield* linkedAccountIds;
  linked.delete(key(email));
  yield* writeLinked(linked);
}, undisturbed);

export function accountEdited(account: MailAccount, fields: (keyof MailboxFields)[]) {
  if (account.sharedVia) return Effect.void;
  const all = shared(account);
  return mutate([
    {
      op: "mailbox.set",
      email: key(account.email),
      fields: Object.fromEntries(fields.map((field) => [field, all[field] ?? null])),
    },
  ]);
}
const readAccounts = S.decodeUnknownEffect(
  S.Struct({
    accounts: readableItems(S.Struct({ email: S.String })),
  }),
);

export const linkMailboxes = Effect.fn("Identity.linkMailboxes")(function* () {
  const owner = getOtterUser();
  if (!owner) return;
  const raw = yield* relayRequest("GET", "/v1/accounts" + PROVIDERS);
  if (getOtterUser() !== owner) return;
  const { accounts } = yield* readAccounts(raw);
  const linked = new Set(accounts.map((account) => key(account.email)));
  const local = yield* accountStore.listSignIns();
  for (const account of local) {
    if (getOtterUser() !== owner) return;
    const email = key(account.email);
    if (linked.has(email) || !isSignedIn(account) || (yield* recordOf(email)) === null) continue;
    const result = yield* Effect.result(link(account));
    if (result._tag === "Success") linked.add(email);
    else if (isSignedOut(result.failure)) return yield* Effect.fail(result.failure);
    else logger.failure("linked-accounts", "Couldn't link mailbox", result.failure);
  }
  for (const email of linked) {
    if (getOtterUser() !== owner) return;
    if ((yield* recordOf(email)) !== null) continue;
    yield* relayRequest("DELETE", accountRoute(email));
    linked.delete(email);
  }
  if (getOtterUser() === owner) yield* writeLinked(linked);
}, undisturbed);

const following = backendState(() => Semaphore.makeUnsafe(1));

type MailboxOwner = ReturnType<typeof mailboxOwner>;
type RemoveLocal = (accountId: string, assertActive: () => void) => Effect.Effect<void, Error>;

export function followMailboxes(removeLocal: RemoveLocal) {
  const owner = mailboxOwner();
  return Semaphore.withPermit(
    following.current(),
    Effect.gen(function* () {
      if (!owner.current() || !(runs("mail") || runs("calendar"))) return;
      const accounts = yield* accountStore.listSignIns();
      if (!owner.current()) return;
      let changed = yield* addMailboxesFromElsewhere(accounts, owner);
      const missing: MailAccount[] = [];
      const ungranted: MailAccount[] = [];
      for (const account of accounts) {
        if (!owner.current()) return;
        const followed = yield* followRecord(account, owner, removeLocal);
        if (followed.changed) changed = true;
        if (followed.unknownToAccount === "mailbox") missing.push(account);
        if (followed.unknownToAccount === "grant") ungranted.push(account);
      }
      if (!owner.current()) return;
      if (changed) broadcast("gmail:accounts-changed");
      yield* tellAccount(missing, ungranted, owner);
    }),
  );
}

const addMailboxesFromElsewhere = Effect.fn("Identity.addMailboxesFromElsewhere")(function* (
  accounts: MailAccount[],
  owner: MailboxOwner,
) {
  const here = new Set(accounts.map((account) => key(account.email)));
  let added = false;
  const records = (yield* entries("mailbox/", storedMailbox))
    .map(({ value }) => value)
    .sort((a, b) => a.addedAt - b.addedAt);
  for (const record of records) {
    if (!owner.current()) break;
    const id = key(record.email);
    if (accountStore.sharedMailbox(id) || here.has(id) || lacksServers(record)) continue;
    yield* accountStore.addAccount(accountFromRecord(record), owner.assertActive);
    added = true;
  }
  return added;
});

const lacksServers = (record: MailboxRecord) => record.provider === "imap" && !record.imap;

const followRecord = Effect.fn("Identity.followRecord")(function* (
  account: MailAccount,
  owner: MailboxOwner,
  removeLocal: RemoveLocal,
) {
  const record = yield* recordOf(account.email);
  const signedIn = isSignedIn(account);
  if (record === null) {
    yield* removeLocal(account.id, owner.assertActive);
    return { changed: true, unknownToAccount: null };
  }
  if (record === undefined)
    return { changed: false, unknownToAccount: signedIn ? ("mailbox" as const) : null };

  if (signedIn) setAsidePasswordForOtherServers(account, record);
  const changed = yield* accountStore.editAccount(
    account.id,
    (current) => followed(current, record, signedIn),
    owner.assertActive,
  );
  const recordPredatesGrants = !record.services;
  const onlyHereKnowsGrant = signedIn && account.services && recordPredatesGrants;
  return { changed, unknownToAccount: onlyHereKnowsGrant ? ("grant" as const) : null };
}, undisturbed);

function setAsidePasswordForOtherServers({ id, imap }: MailAccount, record: MailboxRecord) {
  if (!imap || !record.imap || sameServers(imap, record.imap)) return;
  const password = getImapPassword(id);
  if (password) setAsideImapPassword(id, password, "the Otter account lists other servers for it");
}

const tellAccount = Effect.fn("Identity.tellAccount")(function* (
  missing: MailAccount[],
  ungranted: MailAccount[],
  owner: MailboxOwner,
) {
  for (const account of missing) {
    if (!owner.current()) return;
    yield* accountAdded(account);
  }
  if (!owner.current()) return;
  const grantsUnlessSetElsewhereSince = ungranted.map((account) => ({
    op: "mailbox.set" as const,
    email: key(account.email),
    fields: { services: account.services },
    missing: true as const,
  }));
  yield* mutate(grantsUnlessSetElsewhereSince);
});
