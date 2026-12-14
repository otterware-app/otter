import { ACCOUNT_SERVICES, type ConnectionOptions, type MailProviderKind } from "@otter/contracts";
import type { MailAccount } from "@otter/contracts/mail-model";
import * as Effect from "effect/Effect";
import { attempt, evaluate } from "../effects.ts";
import { accountResources, checkCalendarAccess } from "./access.ts";
import { captureMailbox, getAccount, listAccounts } from "./account-store.ts";
import { removeConnection, signIn } from "./accounts.ts";
import { isSignedIn } from "./sign-in-state.ts";
import type { ConnectionInstance, ConnectionProvider } from "./registry.ts";

function instance(account: MailAccount): ConnectionInstance {
  return {
    id: account.id,
    label: account.email,
    signedIn: isSignedIn(account),
    resources: accountResources(account),
  };
}

const check = Effect.fn("Connections.checkAccount")(function* (account: MailAccount) {
  const owner = captureMailbox(account.id);
  yield* attempt(() => checkCalendarAccess(account));
  yield* evaluate(owner.assertActive);
});

const definitions = {
  google: { kind: "gmail", title: "Google" },
  microsoft: { kind: "outlook", title: "Microsoft" },
  imap: { kind: "imap", title: "IMAP" },
} as const satisfies Record<string, { kind: MailProviderKind; title: string }>;

export function accountProvider(id: keyof typeof definitions): ConnectionProvider {
  const { kind, title } = definitions[id];
  const matches = (account: MailAccount) =>
    !account.sharedVia && (account.provider ?? "gmail") === kind;
  const selected = Effect.gen(function* () {
    const owner = captureMailbox();
    const accounts = yield* attempt(listAccounts);
    yield* evaluate(owner.assertActive);
    return accounts.filter(matches);
  });
  const connect =
    id !== "imap"
      ? (options: ConnectionOptions) =>
          signIn(id, options).pipe(Effect.map((account) => account && instance(account)))
      : undefined;
  return {
    id,
    title,
    source: "account",
    resources: id === "imap" ? ["mail"] : ACCOUNT_SERVICES,
    prepareList:
      id === "imap"
        ? undefined
        : () =>
            selected.pipe(
              Effect.flatMap((accounts) =>
                Effect.forEach(accounts, check, { concurrency: 4, discard: true }),
              ),
            ),
    list: () => selected.pipe(Effect.map((accounts) => accounts.map(instance))),
    check: (accountId) =>
      Effect.gen(function* () {
        const owner = captureMailbox(accountId);
        const account = yield* attempt(() => getAccount(accountId));
        yield* evaluate(owner.assertActive);
        return account && matches(account) ? instance(account) : null;
      }),
    connect,
    reauthorize: connect && ((accountId, options) => connect({ ...options, email: accountId })),
    disconnect: removeConnection,
  };
}
