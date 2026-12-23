import { mockHttp } from "@otter/runtime/testing";
import { mailProvider } from "./mail-provider.ts";
import type { MailAccount } from "@otter/contracts/mail-model";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  addAccount,
  getAccount,
  removeAccount,
  updateAccount,
} from "@otter/runtime/connections/account-store";
import { refreshProfiles } from "@otter/runtime/connections/google-profile";
import {
  getImapPassword,
  loadImapPasswords,
  setImapPassword,
} from "@otter/runtime/connections/imap-passwords";
import { refreshSignatures, saveSignature } from "@otter/extension-mail/core/accounts/signatures";
import { removeLocalAccount } from "@otter/runtime/connections/accounts";
import { accounts } from "@otter/extension-mail/core/operations/accounts";
import { addImapAccount, signInImap } from "@otter/extension-mail/core/operations/imap-accounts";

import { closeMailbox } from "@otter/runtime/connections/session";
import { bindAccountEvents } from "@otter/runtime/account-copy";
import { type GoogleAuth, type MicrosoftAuth, type Platform } from "@otter/runtime/platform";
import { setTestHost } from "@otter/runtime/test-host";
import { drainWrites, writesUnderway } from "@otter/runtime/writes";
import { answering, gate } from "@otter/runtime/testing";

const actions = vi.hoisted(() => ({
  readProfile: vi.fn(),
  getSignature: vi.fn(),
  saveSignature: vi.fn(),
  sendAs: vi.fn(),
  sync: vi.fn(),
  added: vi.fn(),
  removed: vi.fn(),
  edited: vi.fn(),
  removeData: vi.fn(),
  removeProvider: vi.fn(),
  connectImap: vi.fn(),
  connectSmtp: vi.fn(),
}));
vi.mock("@otter/extension-mail/core/providers/index", () => ({
  findProvider: () =>
    mailProvider({
      signatures: {
        get: answering(actions.getSignature),
        set: answering(actions.saveSignature),
      },
      sendAs: actions.sendAs,
      removeAccount: actions.removeProvider,
    }),
  isSignedIn: () => true,
  capabilitiesOf: () => null,
}));
vi.mock("@otter/runtime/connections/linked-accounts", () => ({
  accountAdded: actions.added,
  accountRemoved: actions.removed,
  accountEdited: (...args: unknown[]) => answering(actions.edited)(...args),
  recordOf: () => Effect.succeed(null),
}));
vi.mock("@otter/extension-mail/core/protocols/index", async (original) => ({
  ...(await original<typeof import("@otter/extension-mail/core/protocols/index")>()),
  connectImap: (...args: unknown[]) => answering(actions.connectImap)(...args),
  connectSmtp: (...args: unknown[]) => answering(actions.connectSmtp)(...args),
}));
vi.mock("@otter/extension-mail/core/sync/mail-sync", () => ({
  forgetAccount: (id: string) => closeMailbox(id),
  syncAccount: (...args: unknown[]) => Effect.sync(() => actions.sync(...args)),
}));
vi.mock("@otter/extension-mail/core/storage/mail-store", () => ({
  removeAccountData: (...args: unknown[]) => Effect.sync(() => actions.removeData(...args)),
}));
vi.mock("@otter/extension-mail/core/sync/mail-schedule", () => ({
  removeAccountSchedules: vi.fn(() => Effect.void),
  markMailboxSchedulesForReview: vi.fn(() => Effect.void),
}));
vi.mock("@otter/extension-mail/core/providers/imap/index", () => ({
  resetImapConnection: () => Effect.void,
}));
vi.mock("@otter/extension-mail/core/sync/live-paging", () => ({ forgetLiveCursors: vi.fn() }));
vi.mock("@otter/extension-mail/core/storage/attachment-cache", () => ({
  pruneAttachmentCache: Effect.void,
}));
vi.mock("@otter/extension-mail/core/sync/notifier", () => ({
  updateDockBadge: vi.fn(() => Effect.void),
}));
vi.mock("@otter/extension-calendar/core/calendar-sync", () => ({
  forgetCalendarAccount: vi.fn(() => Effect.void),
}));
vi.mock("@otter/runtime/connections/access", () => ({ forgetRefusals: vi.fn() }));

const id = "mail@example.test";
const key = "imap-password:" + id;
const mailbox: MailAccount = {
  id,
  email: id,
  name: "Owner",
  signature: "before",
  signatureInGmail: true,
};
const imap = {
  username: id,
  imap: { host: "old.example.test", port: 993, security: "tls" as const },
  smtp: { host: "old.example.test", port: 465, security: "tls" as const },
};
const replacement = { ...imap, imap: { ...imap.imap, host: "new.example.test" } };
const oldImap: MailAccount = { ...mailbox, provider: "imap", imap };
const addImap = () =>
  Effect.runPromise(addImapAccount({ email: id, name: "New", password: "new", imap: replacement }));

function host() {
  const files = new Map<string, string>();
  const vault = new Map<string, string>();
  const write = vi.fn(async (name: string, data: Uint8Array | string) => {
    files.set(name, String(data));
  });
  const secrets = {
    get: vi.fn(async (name: string) => vault.get(name) ?? null),
    set: vi.fn(async (name: string, value: string) => {
      vault.set(name, value);
    }),
    delete: vi.fn(async (name: string) => {
      vault.delete(name);
    }),
  };
  const google = vi.fn<GoogleAuth["addAccount"]>();
  const microsoft = vi.fn<MicrosoftAuth["addAccount"]>();
  const broadcast = vi.fn();
  setTestHost({
    files: {
      read: async (name: string) =>
        files.has(name) ? new TextEncoder().encode(files.get(name)!) : null,
      write,
    },
    secrets,
    broadcast,
    log: vi.fn(),
    google: {
      addAccount: google,
      isSignedIn: () => true,
      removeTokens: answering(actions.removeProvider),
      getAccessToken: () => Effect.succeed("mock"),
    },
    microsoft: { available: () => Effect.succeed(true), addAccount: microsoft },
  } as unknown as Platform);
  return { files, write, vault, secrets, broadcast, google, microsoft };
}

function delayed<T>(result: T) {
  const started = gate(),
    release = gate();
  const run = async () => {
    started.resolve();
    await release.promise;
    return result;
  };
  return { started: started.promise, release: release.resolve, run };
}

afterEach(() => vi.unstubAllGlobals());

beforeEach(() => {
  vi.resetAllMocks();
  actions.added.mockReturnValue(Effect.void);
  actions.removed.mockReturnValue(Effect.void);
  actions.edited.mockResolvedValue(undefined);
  actions.connectImap.mockResolvedValue({ logout: () => Effect.void });
  actions.connectSmtp.mockResolvedValue({ quit: () => Effect.void });
  actions.readProfile.mockResolvedValue({});
  mockHttp(async () => Response.json(await actions.readProfile()));
  actions.getSignature.mockResolvedValue("before");
  actions.sendAs.mockResolvedValue([]);
});

describe("Mailbox authorization", () => {
  it.each(["gmail", "outlook"])(
    "does not accept a delayed %s sign-in as a different Otter user",
    async (provider) => {
      const device = host();
      bindAccountEvents("A");
      if (provider === "gmail") await Effect.runPromise(addAccount(mailbox));
      const pending = delayed({ ...mailbox, name: "stale", granted: ["mail" as const] });
      device.google.mockImplementation(answering(pending.run));
      device.microsoft.mockImplementation(answering(pending.run));
      const signIn =
        provider === "gmail"
          ? Effect.runPromise(accounts.addAccount({ email: id }))
          : Effect.runPromise(accounts.addOutlookAccount({ email: id }));
      await pending.started;
      bindAccountEvents("B");
      pending.release();
      await expect(signIn).rejects.toThrow("account changed");
      expect(await Effect.runPromise(getAccount(id))).toEqual(
        provider === "gmail" ? mailbox : null,
      );
      expect(actions.added).not.toHaveBeenCalled();
      expect(device.broadcast).not.toHaveBeenCalled();
      expect(actions.sync).not.toHaveBeenCalled();
    },
  );

  it("recognizes a replacement even when consent had no login hint", async () => {
    const device = host();
    await Effect.runPromise(addAccount(mailbox));
    const pending = delayed({ ...mailbox, granted: ["calendar" as const] });
    device.google.mockImplementation(answering(pending.run));
    const signIn = Effect.runPromise(accounts.addAccount({}));
    await pending.started;
    await Effect.runPromise(removeAccount(id));
    await Effect.runPromise(addAccount({ ...mailbox, name: "Replacement" }));
    pending.release();
    await expect(signIn).rejects.toThrow(/removed/);
    expect(await Effect.runPromise(getAccount(id))).toEqual({
      ...mailbox,
      name: "Replacement",
    });
    expect(actions.added).not.toHaveBeenCalled();
  });

  it("rejects resumed profile edits and restores the previous file before the next owner edits", async () => {
    const device = host();
    await Effect.runPromise(addAccount(mailbox));
    const pause = delayed(undefined);
    device.write.mockImplementationOnce(pause.run);
    const edit = Effect.runPromise(
      accounts.updateAccount({ accountId: id, displayName: "Old account" }),
    );
    await pause.started;
    bindAccountEvents("new");
    const fresh = Effect.runPromise(updateAccount(id, { color: "#fff" }));
    pause.release();
    await expect(edit).rejects.toThrow("account changed");
    await fresh;
    expect((await Effect.runPromise(getAccount(id)))?.displayName).toBeUndefined();
    expect(JSON.parse(device.files.get("accounts.json")!)[0]).toMatchObject({
      name: "Owner",
      color: "#fff",
    });
    expect(actions.edited).not.toHaveBeenCalled();
    expect(device.broadcast).not.toHaveBeenCalled();
  });

  it("leaves a replacement mailbox alone when a previous profile and signature finish", async () => {
    const device = host();
    await Effect.runPromise(addAccount(mailbox));
    const profile = delayed({ name: "Old" }),
      signature = delayed("old");
    actions.readProfile.mockImplementation(profile.run);
    actions.getSignature.mockImplementation(signature.run);
    const updates = Promise.all([
      Effect.runPromise(refreshProfiles()),
      Effect.runPromise(refreshSignatures()),
    ]);
    await Promise.all([profile.started, signature.started]);
    await Effect.runPromise(removeAccount(id));
    const next = { ...mailbox, name: "New", signature: "new" };
    await Effect.runPromise(addAccount(next));
    profile.release();
    signature.release();
    await updates;
    expect(await Effect.runPromise(getAccount(id))).toEqual(next);
    expect(actions.edited).not.toHaveBeenCalled();
    expect(actions.sendAs).not.toHaveBeenCalled();
    expect(device.broadcast).not.toHaveBeenCalled();
  });

  it("does not replace a new signature or profile edit with an earlier refresh", async () => {
    host();
    await Effect.runPromise(addAccount(mailbox));
    const profile = delayed({ name: "Old", picture: "avatar" }),
      signature = delayed("old");
    actions.readProfile.mockImplementation(profile.run);
    actions.getSignature.mockImplementation(signature.run);
    const updates = Promise.all([
      Effect.runPromise(refreshProfiles()),
      Effect.runPromise(refreshSignatures()),
    ]);
    await Promise.all([profile.started, signature.started]);
    await Effect.runPromise(updateAccount(id, { name: "Manual", signature: "Manual" }));
    profile.release();
    signature.release();
    await updates;
    expect(await Effect.runPromise(getAccount(id))).toMatchObject({
      name: "Manual",
      signature: "Manual",
      picture: "avatar",
    });
    expect(actions.edited).toHaveBeenCalledWith(expect.objectContaining({ picture: "avatar" }), [
      "picture",
    ]);
  });

  it("applies simultaneous alias picture edits to the latest mailbox state", async () => {
    host();
    await Effect.runPromise(addAccount(oldImap));
    const picture = "data:image/png;base64,QQ==";
    const setPicture = (address: string) =>
      Effect.runPromise(
        accounts.updateAccount({
          accountId: id,
          aliasPicture: { address, picture },
        }),
      );
    await Promise.all([setPicture("FIRST@example.test"), setPicture("second@example.test")]);
    expect((await Effect.runPromise(getAccount(id)))?.aliasPictures).toEqual({
      "first@example.test": picture,
      "second@example.test": picture,
    });
  });

  it("serializes signature writes and keeps the last requested value", async () => {
    host();
    await Effect.runPromise(addAccount(mailbox));
    const pending = delayed("old");
    actions.saveSignature.mockImplementationOnce(pending.run).mockResolvedValueOnce("new");
    const previous = Effect.runPromise(saveSignature(mailbox, "old"));
    await pending.started;
    const latest = Effect.runPromise(saveSignature(mailbox, "new"));
    expect(actions.saveSignature).toHaveBeenCalledTimes(1);
    pending.release();
    await Promise.all([previous, latest]);
    expect(actions.saveSignature).toHaveBeenCalledTimes(2);
    expect((await Effect.runPromise(getAccount(id)))?.signature).toBe("new");
  });

  it("does not start a queued signature change after mailbox replacement", async () => {
    host();
    await Effect.runPromise(addAccount(mailbox));
    const pending = delayed("old");
    actions.saveSignature.mockImplementation(pending.run);
    const previous = Effect.runPromise(saveSignature(mailbox, "old"));
    await pending.started;
    const queued = Effect.runPromise(saveSignature(mailbox, "queued"));
    await Effect.runPromise(removeAccount(id));
    await Effect.runPromise(addAccount({ ...mailbox, signature: "replacement" }));
    pending.release();
    const writes = await Promise.allSettled([previous, queued]);
    expect(writes.map((item) => item.status)).toEqual(["rejected", "rejected"]);
    expect(actions.saveSignature).toHaveBeenCalledTimes(1);
    expect((await Effect.runPromise(getAccount(id)))?.signature).toBe("replacement");
  });

  it("a signature reply cannot write into another backend with the same address", async () => {
    host();
    await Effect.runPromise(addAccount(mailbox));
    const waiting = delayed("old");
    actions.saveSignature.mockImplementation(waiting.run);
    const save = Effect.runPromise(saveSignature(mailbox, "old"));
    await waiting.started;
    const second = host();
    await Effect.runPromise(addAccount({ ...mailbox, signature: "new" }));
    waiting.release();
    await expect(save).rejects.toThrow("account changed");
    expect((await Effect.runPromise(getAccount(id)))?.signature).toBe("new");
    expect(second.write).toHaveBeenCalledOnce();
  });

  it("does not unlink a replacement user's mailbox after a delayed provider cleanup", async () => {
    host();
    await Effect.runPromise(addAccount(mailbox));
    const pending = delayed(undefined);
    actions.removeProvider.mockImplementation(pending.run);
    const remove = Effect.runPromise(accounts.removeAccount({ accountId: id }));
    await pending.started;
    bindAccountEvents("B");
    pending.release();
    await expect(remove).rejects.toThrow("account changed");
    expect(await Effect.runPromise(getAccount(id))).toEqual(mailbox);
    expect(actions.removed).not.toHaveBeenCalled();
    expect(actions.removeData).not.toHaveBeenCalled();
  });
});

describe("IMAP credential lifetime", () => {
  it("does not call SMTP after the initiating account changes during IMAP verification", async () => {
    const device = host();
    const pending = delayed({ logout: () => Effect.void });
    actions.connectImap.mockImplementation(pending.run);
    const adding = addImap();
    await pending.started;
    bindAccountEvents("someone");
    pending.release();
    await expect(adding).rejects.toThrow("account changed");
    expect(actions.connectSmtp).not.toHaveBeenCalled();
    expect(device.vault.size).toBe(0);
    expect(await Effect.runPromise(getAccount(id))).toBeNull();
    expect(actions.added).not.toHaveBeenCalled();
  });

  it("does not sign in an address removed and added back during SMTP verification", async () => {
    const device = host();
    await Effect.runPromise(addAccount(oldImap));
    const pending = delayed({ quit: () => Effect.void });
    actions.connectSmtp.mockImplementation(pending.run);
    const signingIn = Effect.runPromise(signInImap({ accountId: id, password: "before" }));
    await pending.started;
    await Effect.runPromise(removeAccount(id));
    await Effect.runPromise(addAccount({ ...oldImap, imap: replacement }));
    pending.release();
    await expect(signingIn).rejects.toThrow(/removed/);
    expect(device.vault.size).toBe(0);
    expect(getImapPassword(id)).toBeNull();
  });

  it("never exposes new credentials to the old server after a failed config write, even on reload", async () => {
    const device = host();
    await Effect.runPromise(addAccount(oldImap));
    await Effect.runPromise(setImapPassword(id, "old"));
    device.write.mockRejectedValueOnce(new Error("full"));
    await expect(addImap()).rejects.toThrow("full");
    expect(device.secrets.set).not.toHaveBeenCalledWith(key, "new");
    expect(device.vault.get(key)).toBe("old");
    expect(getImapPassword(id)).toBe("old");
    expect((await Effect.runPromise(getAccount(id)))?.imap).toEqual(imap);
    await Effect.runPromise(loadImapPasswords());
    expect(getImapPassword(id)).toBe("old");
    expect(actions.added).not.toHaveBeenCalled();
    expect(actions.sync).not.toHaveBeenCalled();
  });

  it("restores prior settings and login on a failed password save", async () => {
    const device = host();
    await Effect.runPromise(addAccount(oldImap));
    await Effect.runPromise(setImapPassword(id, "old"));
    device.secrets.set.mockRejectedValueOnce(new Error("locked"));
    await expect(addImap()).rejects.toThrow("locked");
    expect(await Effect.runPromise(getAccount(id))).toEqual(oldImap);
    expect(getImapPassword(id)).toBe("old");
    expect(device.vault.get(key)).toBe("old");
    expect(actions.added).not.toHaveBeenCalled();
  });

  it("keeps the original address key and does not pair credentials with old settings", async () => {
    const device = host();
    await Effect.runPromise(addAccount(oldImap));
    await Effect.runPromise(setImapPassword(id, "old"));
    const next = await addImap();
    expect(getImapPassword(id, imap)).toBeNull();
    expect(getImapPassword(id, next.imap)).toBe("new");
    expect(device.vault.get(key)).toBe("new");
    expect(device.files.get("accounts.json")).not.toContain('"password"');
    expect(actions.added).toHaveBeenCalledOnce();
    await Effect.runPromise(signInImap({ accountId: id, password: "renewed" }));
    expect(getImapPassword(id)).toBe("renewed");
    expect(actions.added).toHaveBeenCalledTimes(2);
  });

  it("finishes an accepted password write before shutdown releases the host", async () => {
    const device = host();
    await Effect.runPromise(addAccount(oldImap));
    const delayedSet = delayed(undefined);
    device.secrets.set.mockImplementationOnce(delayedSet.run);
    const writing = Effect.runPromise(setImapPassword(id, "saved"));
    await delayedSet.started;
    expect(writesUnderway()).toBe(true);
    let stopped = false;
    const stopping = Effect.runPromise(drainWrites).then(() => {
      stopped = true;
    });
    await Promise.resolve();
    expect(stopped).toBe(false);
    delayedSet.release();
    await Promise.all([writing, stopping]);
    expect(stopped).toBe(true);
    expect(getImapPassword(id)).toBe("saved");
  });

  it("never puts a delayed secret into the new host's password cache", async () => {
    const first = host();
    await Effect.runPromise(addAccount(oldImap));
    const delayedSet = delayed(undefined);
    first.secrets.set.mockImplementationOnce(delayedSet.run);
    const writing = Effect.runPromise(setImapPassword(id, "old"));
    await delayedSet.started;
    const second = host();
    await Effect.runPromise(addAccount(oldImap));
    await Effect.runPromise(setImapPassword(id, "new"));
    delayedSet.release();
    await expect(writing).rejects.toThrow("account changed");
    expect(getImapPassword(id)).toBe("new");
    expect(second.secrets.set).toHaveBeenCalledOnce();
  });

  it("never resumes cleanup against a replacement host after awaiting secret deletion", async () => {
    const first = host();
    await Effect.runPromise(addAccount(oldImap));
    await Effect.runPromise(setImapPassword(id, "old"));
    const delayedDelete = delayed(undefined);
    first.secrets.delete.mockImplementationOnce(delayedDelete.run);
    const removing = Effect.runPromise(removeLocalAccount(id));
    await delayedDelete.started;
    const second = host();
    await Effect.runPromise(addAccount(oldImap));
    await Effect.runPromise(setImapPassword(id, "new"));
    delayedDelete.release();
    await expect(removing).rejects.toThrow("account changed");
    expect(await Effect.runPromise(getAccount(id))).toEqual(oldImap);
    expect(getImapPassword(id)).toBe("new");
    expect(second.write).toHaveBeenCalledOnce();
    expect(actions.removeData).not.toHaveBeenCalled();
  });
});
