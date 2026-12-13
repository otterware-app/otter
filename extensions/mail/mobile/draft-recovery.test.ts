import { mailboxPrincipal } from "@otter/contracts/mail";
import { expect, it, vi } from "vite-plus/test";
import { loadRecovery, retainDraft, type RecoveryDraft } from "./draft-recovery.ts";
import type { Mailbox } from "./mailboxes.ts";

const disk = vi.hoisted(() => new Map<string, Uint8Array>());
vi.mock("@otter/otter-mail-mobile/extension-kit/core", () => ({ fake: true }));
vi.mock("@otter/mobile/native", () => ({ native: {} }));
vi.mock("@otter/mobile/files", () => ({
  appFiles: (root: string) => ({
    read: async (path: string) => disk.get(root + "/" + path) ?? null,
    write: async (path: string, data: string) => {
      disk.set(root + "/" + path, new TextEncoder().encode(data));
    },
    remove: async (path: string) => {
      disk.delete(root + "/" + path);
    },
  }),
}));

function mailbox(username: string): Mailbox {
  const account = {
    id: "shared",
    email: "shared@example.test",
    name: "Me",
    provider: "imap" as const,
    imap: {
      username,
      imap: { host: "in.test", port: 993, security: "tls" as const },
      smtp: { host: "out.test", port: 587, security: "starttls" as const },
    },
  };
  return { account, look: account, enabled: true };
}

it("keeps local edits and attachments available only to the same owner and login", async () => {
  const original = mailbox("original");
  const draft: RecoveryDraft = {
    id: crypto.randomUUID(),
    account: original.account.id,
    principal: mailboxPrincipal(original.account),
    sender: { id: original.account.id, address: original.account.email },
    fields: { to: "", cc: "", bcc: "", subject: "Private", body: "My text" },
    bodyHtml: "",
    updated: 1,
    anchor: { sessionKey: "session", draftId: null, messageId: null, revision: null },
  };
  const files = [{ name: "private.txt", size: 1, mimeType: "text/plain", base64: "YQ==" }];
  await retainDraft("owner", draft, files);
  expect(disk.size).toBe(2);
  expect(await loadRecovery("owner", draft.id, [mailbox("other")])).toBeNull();
  expect(await loadRecovery("other", draft.id, [original])).toBeNull();
  expect(await loadRecovery("owner", draft.id, [original])).toMatchObject({ record: draft, files });
  await retainDraft("owner", { ...draft, principal: undefined }, files);
  expect(await loadRecovery("owner", draft.id, [original])).toBeNull();
  expect(disk.size).toBe(2);
});
