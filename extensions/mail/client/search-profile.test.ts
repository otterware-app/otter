import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vite-plus/test";
import { followOtterAccount } from "@otter/client/otter-account";
import { mailApi } from "./api.ts";
import { contactsQuery } from "./compose.ts";
import { mailIdentity } from "./identity.ts";
import { searchMailboxes, searchProfile } from "./search-profile.ts";
import type { MailAccount, ContactSuggestion } from "./types.ts";

vi.mock("@otter/client/otter-account", () => ({ followOtterAccount: vi.fn() }));
vi.mock("./api.ts", () => ({ mailApi: { suggestContacts: vi.fn() } }));

const user = { id: "alice", email: "alice@example.test", name: null, picture: null };
const account: MailAccount = { id: "a", email: user.email, name: "Alice" };
const mailboxes = searchMailboxes([account]);
const alice = searchProfile({ userId: user.id, copy: "1" }, mailboxes)!;

describe("Mail search profile", () => {
  it("shares one live subscription and never reuses identity when remounting", () => {
    const off = vi.fn();
    vi.mocked(followOtterAccount).mockReturnValue(off);
    const first = vi.fn();
    const second = vi.fn();
    const stopFirst = mailIdentity.subscribe(first);
    const stopSecond = mailIdentity.subscribe(second);
    expect(followOtterAccount).toHaveBeenCalledOnce();
    expect(mailIdentity.read()).toBeNull();
    const update = vi.mocked(followOtterAccount).mock.calls[0]![0];
    update({ user, accountDataId: "1", realtime: "connecting" });
    update({ user, accountDataId: "1", realtime: "live" });
    expect(first).toHaveBeenCalledOnce();
    expect(searchProfile(mailIdentity.read(), mailboxes)).toEqual(alice);
    stopFirst();
    expect(off).not.toHaveBeenCalled();
    update({ user: null, accountDataId: "1", realtime: "off" });
    const expired = searchProfile(mailIdentity.read(), mailboxes)!;
    expect(expired.userId).toBeUndefined();
    expect(expired.scopeKey).not.toEqual(alice.scopeKey);
    update({ user, accountDataId: "1", realtime: "live" });
    expect(searchProfile(mailIdentity.read(), mailboxes)).toEqual(alice);
    expect(second).toHaveBeenCalledTimes(3);
    stopSecond();
    expect(off).toHaveBeenCalledOnce();
    expect(mailIdentity.read()).toBeNull();
    const stopAgain = mailIdentity.subscribe(first);
    expect(mailIdentity.read()).toBeNull();
    stopAgain();
    expect(off).toHaveBeenCalledTimes(2);
  });

  it("distinguishes ownership, permissions and mailbox changes from cosmetic edits", () => {
    const b = { ...account, id: "b" };
    expect(searchMailboxes([b, account])).toEqual(searchMailboxes([{ ...account, name: "A" }, b]));
    expect(searchMailboxes([{ ...account, signedOut: true }])).not.toEqual(mailboxes);
    expect(searchMailboxes([{ ...account, services: ["calendar"] }])).not.toEqual(mailboxes);
    expect(searchMailboxes([{ ...account, email: "changed@example.test" }])).not.toEqual(mailboxes);
    expect(searchProfile(null, mailboxes)).toBeNull();
    expect(searchProfile({ userId: null }, mailboxes)?.userId).toBeNull();
    expect(searchProfile({ userId: "alice", copy: "2" }, mailboxes)?.scopeKey).not.toBe(
      alice.scopeKey,
    );
    expect(searchProfile({ userId: "bob", copy: "1" }, mailboxes)?.scopeKey).not.toBe(
      alice.scopeKey,
    );
    expect(searchProfile({ userId: "alice", copy: "1" }, [])?.scopeKey).not.toBe(alice.scopeKey);
  });

  it("keeps an in-flight suggestion and previously cached contacts out of a replacement profile", async () => {
    const client = new QueryClient();
    const bob = searchProfile({ userId: "bob", copy: "2" }, mailboxes)!;
    const contacts = [{ name: "Alice", email: "alice@example.test" }];
    let finish!: (value: ContactSuggestion[]) => void;
    vi.mocked(mailApi.suggestContacts).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const first = contactsQuery("al", alice.scopeKey);
    const second = contactsQuery("al", bob.scopeKey);
    const delayed = client.fetchQuery(first);
    const observer = new QueryObserver(client, second);
    finish(contacts);
    await delayed;
    expect(observer.getCurrentResult().data).toBeUndefined();
    observer.setOptions(first);
    expect(observer.getCurrentResult().data).toEqual(contacts);
    observer.setOptions(second);
    expect(observer.getCurrentResult().data).toBeUndefined();
    observer.setOptions(first);
    observer.setOptions(contactsQuery("al"));
    expect(observer.getCurrentResult().data).toBeUndefined();
    expect(observer.options.enabled).toBe(false);
  });
});
