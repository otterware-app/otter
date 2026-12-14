import type { MailAccount } from "@otter/contracts/mail-model";
import type { MailOperations } from "@otter/contracts/mail-operations";
import { attempt, type Operations } from "@otter/runtime/effects";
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
import { graph, graphBatch, GraphError, ok, type Page } from "@otter/runtime/connections/graph";
import { isSignedIn } from "@otter/runtime/connections/sign-in-state";
import { withImap } from "../providers/imap/connection.ts";
import { forgetFolders } from "../providers/imap/folders.ts";
import { captureMailActivity } from "../activity.ts";
import { syncAccount } from "../sync/mail-sync.ts";
import { assertMailbox, assertString } from "./input.ts";

type DirectoryEntry = { id: string; mail?: string | null; displayName?: string | null };
const directoryFields = "id,mail,displayName";
const address = (value: string) => value.trim().toLowerCase();
const valid = (email: string) => /^[^\s@/\\?#]+@[^\s@/\\?#]+\.[^\s@/\\?#]+$/.test(email);
const inbox = (id: string) => `/users/${encodeURIComponent(id)}/mailFolders/inbox?$select=id`;

async function connection(id: string) {
  const owner = captureMailActivity(assertMailbox(id))!;
  const account = await getAccount(id);
  const check = () => {
    owner.assertActive();
    assertMailbox(id);
    if (account?.provider !== "outlook" || account.sharedVia || !isSignedIn(id))
      throw new UserError("Choose a signed-in Microsoft 365 account.");
    if (!account.sharedMail)
      throw new UserError("Allow shared mailboxes for this Microsoft account first.");
  };
  check();
  return { check, directory: account?.sharedMail === "directory" };
}

async function discoverFolders(id: string) {
  return withImap(id, async (client) => {
    const shared = await client.sharedFolders();
    if (!shared.length) return [];
    const listed = new Set((await client.list()).filter((f) => f.selectable).map((f) => f.path));
    return shared.map(({ path }) => ({ path, included: listed.has(path) }));
  });
}

export const sharedMailboxes = {
  listSharedFolders: (p) =>
    attempt(async () => {
      const id = assertMailbox(p?.accountId);
      const owner = captureMailActivity(id)!;
      const folders = await discoverFolders(id);
      owner.assertActive();
      return folders;
    }),
  setSharedFolder: (p) =>
    attempt(async () => {
      const id = assertMailbox(p?.accountId);
      const owner = captureMailActivity(id)!;
      const path = assertString(p.path, "path");
      if (typeof p.enabled !== "boolean")
        throw new UserError("Choose whether to sync this folder.");
      if (p.enabled) {
        const folders = await discoverFolders(id);
        owner.assertActive();
        if (!folders.some((f) => f.path === path && !f.included))
          throw new UserError("This shared folder is no longer available to add.");
        await withImap(id, (client) => client.status(path));
      }
      await editAccount(
        id,
        (account) => {
          if (!account.imap) throw new UserError("Choose an IMAP account.");
          const paths = new Set(account.sharedFolders);
          if (p.enabled) paths.add(path);
          else paths.delete(path);
          return { ...account, sharedFolders: [...paths] };
        },
        owner.assertActive,
      );
      owner.assertActive();
      forgetFolders(id);
      broadcast("gmail:accounts-changed");
      syncAccount(id, { force: true });
    }),
  listSharedMailboxes: (p) =>
    attempt(async (signal) => {
      const id = p?.accountId;
      const { check, directory } = await connection(id);
      if (!directory)
        throw new UserError("Allow directory access to find mailboxes, or enter an address.");
      const query = new URLSearchParams({ $select: directoryFields, $top: "20" });
      if (p.pageToken) query.set("$skiptoken", assertString(p.pageToken, "pageToken"));
      const page = await graph<Page<DirectoryEntry>>(id, `/users?${query}`, {
        signal,
        assertActive: check,
      });
      check();
      const candidates = (page.value ?? []).flatMap((user) => {
        const email = address(user.mail ?? "");
        if (!user.id || !valid(email) || isAccountId(email)) return [];
        return [{ email, name: user.displayName?.trim() || email, userId: user.id }];
      });
      const results = await graphBatch(
        id,
        candidates.map((user) => ({ method: "GET", url: inbox(user.userId) })),
        { signal },
      );
      check();
      if (
        candidates.some(
          (_, i) =>
            !results[i] ||
            results[i].status === 401 ||
            results[i].status === 429 ||
            results[i].status >= 500,
        )
      )
        throw new UserError("Microsoft couldn’t check all of these mailboxes. Try again.");
      const next = page["@odata.nextLink"];
      return {
        mailboxes: candidates.filter((user, i) => ok(results[i]) && !isAccountId(user.email)),
        pageToken: next ? (new URL(next).searchParams.get("$skiptoken") ?? undefined) : undefined,
      };
    }),
  addSharedMailbox: (p) =>
    attempt(async (signal) => {
      const id = p?.accountId;
      const { check, directory } = await connection(id);
      const email = address(assertString(p.email, "email"));
      if (!valid(email)) throw new UserError("Enter the shared mailbox’s email address.");
      if (isAccountId(email)) throw new UserError(`${email} is already added.`);
      const target = captureMailbox(email);
      const assertActive = () => {
        check();
        target.assertActive();
        signal.throwIfAborted();
      };
      let name = email;
      let graphUserId: string | undefined;
      try {
        if (p.userId) {
          if (!directory) throw new UserError("Allow directory access to choose a mailbox.");
          const user = await graph<DirectoryEntry>(
            id,
            `/users/${encodeURIComponent(assertString(p.userId, "userId"))}?$select=${directoryFields}`,
            { signal, assertActive },
          );
          if (!user.id || address(user.mail ?? "") !== email)
            throw new UserError("The directory entry changed. Find the mailbox again.");
          graphUserId = user.id;
          name = user.displayName?.trim() || email;
        }
        const user = graphUserId ?? email;
        await graph(id, inbox(user), { signal, assertActive });
        await graph(id, `/users/${encodeURIComponent(user)}/mailFolders?$select=id&$top=1`, {
          signal,
          assertActive,
        });
      } catch (error) {
        if (error instanceof GraphError && [400, 403, 404].includes(error.status))
          throw new UserError(
            `Microsoft couldn’t open ${email}. Check the address and ask your administrator to grant ${id} Full Access.`,
          );
        throw error;
      }
      const mailbox: MailAccount = {
        id: email,
        email,
        name,
        sharedVia: id,
        graphUserId,
        provider: "outlook",
        services: ["mail"],
      };
      await commitAuthorization(id, assertActive, async () => {
        const accounts = await listAccounts();
        assertActive();
        if (accounts.some((a) => a.id === email || (graphUserId && a.graphUserId === graphUserId)))
          throw new UserError(`${email} is already added.`);
        await addAccount(mailbox, assertActive);
      });
      assertActive();
      broadcast("gmail:accounts-changed");
      syncAccount(email, { force: true });
      return { ...mailbox, capabilities: capabilitiesOf(mailbox) };
    }),
} satisfies Partial<Operations<MailOperations>>;
