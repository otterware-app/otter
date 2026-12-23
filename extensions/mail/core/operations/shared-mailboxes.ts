import { isProviderFailure, type ProviderFailure } from "@otter/contracts/failures";
import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import type { MailAccount } from "@otter/contracts/mail-model";
import type { MailOperations } from "@otter/contracts/mail-operations";
import { evaluate, type Operations } from "@otter/runtime/effects";
import { broadcast } from "@otter/runtime/events";
import { UserError } from "@otter/runtime/logger";
import {
  editAccount,
  addAccount,
  captureMailbox,
  commitAuthorization,
  getAccount,
  isAccountId,
  listAccounts,
} from "@otter/runtime/connections/account-store";
import { capabilitiesOf } from "@otter/runtime/connections/account-view";
import {
  askGraph,
  graphBatch,
  ok,
  pageOf,
  tellGraph,
  type BatchResponse,
} from "@otter/runtime/connections/graph";
import { isSignedIn } from "@otter/runtime/connections/sign-in-state";
import { useImapClient } from "../providers/imap/connection.ts";
import { forgetFolders } from "../providers/imap/folders.ts";
import { captureMailActivity } from "../activity.ts";
import { syncAccount } from "../sync/mail-sync.ts";
import { assertMailbox, requiredMailbox, requiredString } from "./input.ts";

const directoryEntry = S.Struct({
  id: S.String,
  mail: S.optional(S.NullOr(S.String)),
  displayName: S.optional(S.NullOr(S.String)),
});
const directoryPage = pageOf(directoryEntry);
const directoryFields = "id,mail,displayName";
const address = (value: string) => value.trim().toLowerCase();
const valid = (email: string) => /^[^\s@/\\?#]+@[^\s@/\\?#]+\.[^\s@/\\?#]+$/.test(email);
const inbox = (id: string) => `/users/${encodeURIComponent(id)}/mailFolders/inbox?$select=id`;

const connection = Effect.fnUntraced(function* (accountId: unknown) {
  const id = yield* requiredMailbox(accountId);
  const owner = captureMailActivity(id)!;
  const account = yield* getAccount(id);
  const check = () => {
    owner.assertActive();
    assertMailbox(id);
    if (account?.provider !== "outlook" || account.sharedVia || !isSignedIn(id))
      throw new UserError("Choose a signed-in Microsoft 365 account.");
    if (!account.sharedMail)
      throw new UserError("Allow shared mailboxes for this Microsoft account first.");
  };
  yield* evaluate(check);
  return { id, check, directory: account?.sharedMail === "directory" };
});

const discoverFolders = (id: string) =>
  useImapClient(id, (client) =>
    Effect.gen(function* () {
      const shared = yield* client.sharedFolders();
      if (!shared.length) return [];
      const listed = new Set((yield* client.list()).filter((f) => f.selectable).map((f) => f.path));
      return shared.map(({ path }) => ({ path, included: listed.has(path) }));
    }),
  );

const unanswered = (answer: BatchResponse | undefined) =>
  !answer || answer.status === 401 || answer.status === 429 || answer.status >= 500;

const refused = (email: string, via: string) => (error: ProviderFailure) =>
  Effect.fail(
    [400, 403, 404].includes(error.status ?? 0)
      ? new UserError(
          `Microsoft couldn’t open ${email}. Check the address and ask your administrator to grant ${via} Full Access.`,
        )
      : error,
  );

export const sharedMailboxes = {
  listSharedFolders: (p) =>
    Effect.gen(function* () {
      const id = yield* requiredMailbox(p?.accountId);
      const owner = captureMailActivity(id)!;
      const folders = yield* discoverFolders(id);
      yield* evaluate(owner.assertActive);
      return folders;
    }),
  setSharedFolder: (p) =>
    Effect.gen(function* () {
      const id = yield* requiredMailbox(p?.accountId);
      const owner = captureMailActivity(id)!;
      const path = yield* requiredString(p.path, "path");
      if (typeof p.enabled !== "boolean")
        return yield* Effect.fail(new UserError("Choose whether to sync this folder."));
      if (p.enabled) {
        const folders = yield* discoverFolders(id);
        yield* evaluate(owner.assertActive);
        if (!folders.some((f) => f.path === path && !f.included))
          return yield* Effect.fail(
            new UserError("This shared folder is no longer available to add."),
          );
        yield* useImapClient(id, (client) => client.status(path));
      }
      yield* Effect.uninterruptible(
        editAccount(
          id,
          (account) => {
            if (!account.imap) throw new UserError("Choose an IMAP account.");
            const paths = new Set(account.sharedFolders);
            if (p.enabled) paths.add(path);
            else paths.delete(path);
            return { ...account, sharedFolders: [...paths] };
          },
          owner.assertActive,
        ),
      );
      yield* evaluate(owner.assertActive);
      forgetFolders(id);
      broadcast("gmail:accounts-changed");
      yield* syncAccount(id, { force: true });
    }),
  listSharedMailboxes: (p) =>
    Effect.gen(function* () {
      const { id, check, directory } = yield* connection(p?.accountId);
      if (!directory)
        return yield* Effect.fail(
          new UserError("Allow directory access to find mailboxes, or enter an address."),
        );
      const query = new URLSearchParams({ $select: directoryFields, $top: "20" });
      if (p.pageToken) query.set("$skiptoken", yield* requiredString(p.pageToken, "pageToken"));
      const page = yield* askGraph(directoryPage, id, `/users?${query}`, {
        assertActive: check,
      });
      yield* evaluate(check);
      const candidates = (page.value ?? []).flatMap((user) => {
        const email = address(user.mail ?? "");
        if (!user.id || !valid(email) || isAccountId(email)) return [];
        return [{ email, name: user.displayName?.trim() || email, userId: user.id }];
      });
      const results = yield* graphBatch(
        id,
        candidates.map((user) => ({ method: "GET", url: inbox(user.userId) })),
      );
      yield* evaluate(check);
      if (candidates.some((_, i) => unanswered(results[i])))
        return yield* Effect.fail(
          new UserError("Microsoft couldn’t check all of these mailboxes. Try again."),
        );
      const next = page["@odata.nextLink"];
      return {
        mailboxes: candidates.filter((user, i) => ok(results[i]) && !isAccountId(user.email)),
        pageToken: next ? (new URL(next).searchParams.get("$skiptoken") ?? undefined) : undefined,
      };
    }),
  addSharedMailbox: (p) =>
    Effect.gen(function* () {
      const { id, check, directory } = yield* connection(p?.accountId);
      const email = address(yield* requiredString(p.email, "email"));
      if (!valid(email))
        return yield* Effect.fail(new UserError("Enter the shared mailbox’s email address."));
      if (isAccountId(email))
        return yield* Effect.fail(new UserError(`${email} is already added.`));
      const target = captureMailbox(email);
      const assertActive = () => {
        check();
        target.assertActive();
      };
      const open = Effect.gen(function* () {
        if (!p.userId) return { name: email, graphUserId: undefined };
        if (!directory)
          return yield* Effect.fail(new UserError("Allow directory access to choose a mailbox."));
        const userId = yield* requiredString(p.userId, "userId");
        const path = `/users/${encodeURIComponent(userId)}?$select=${directoryFields}`;
        const user = yield* askGraph(directoryEntry, id, path, { assertActive });
        if (!user.id || address(user.mail ?? "") !== email)
          return yield* Effect.fail(
            new UserError("The directory entry changed. Find the mailbox again."),
          );
        return { name: user.displayName?.trim() || email, graphUserId: user.id };
      }).pipe(
        Effect.tap(({ graphUserId }) => {
          const user = graphUserId ?? email;
          const folders = `/users/${encodeURIComponent(user)}/mailFolders?$select=id&$top=1`;
          return Effect.andThen(
            tellGraph(id, inbox(user), { assertActive }),
            tellGraph(id, folders, { assertActive }),
          );
        }),
        Effect.catchIf(isProviderFailure, refused(email, id)),
      );
      const { name, graphUserId } = yield* open;
      const mailbox: MailAccount = {
        id: email,
        email,
        name,
        sharedVia: id,
        graphUserId,
        provider: "outlook",
        services: ["mail"],
      };
      yield* Effect.scoped(
        Effect.gen(function* () {
          const signal = yield* Effect.abortSignal;
          const assertWanted = () => {
            assertActive();
            signal.throwIfAborted();
          };
          yield* commitAuthorization(
            id,
            assertWanted,
            Effect.gen(function* () {
              const accounts = yield* listAccounts();
              yield* evaluate(assertWanted);
              if (
                accounts.some(
                  (a) => a.id === email || (graphUserId && a.graphUserId === graphUserId),
                )
              )
                return yield* Effect.fail(new UserError(`${email} is already added.`));
              yield* addAccount(mailbox, assertWanted);
            }),
          );
        }),
      );
      yield* evaluate(assertActive);
      broadcast("gmail:accounts-changed");
      yield* syncAccount(email, { force: true });
      return { ...mailbox, capabilities: yield* evaluate(() => capabilitiesOf(mailbox)) };
    }),
} satisfies Partial<Operations<MailOperations>>;
