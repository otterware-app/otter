import * as S from "effect/Schema";
import { host } from "@otter/client/host";
import { mailApi } from "../client/api.ts";
import type { ComposeAttachment } from "../client/types.ts";
import type { DraftAnchor } from "../client/drafts.ts";
import { useOtterAccount } from "@otter/client/otter-account";
import { appFiles } from "@otter/mobile/files";
import { native } from "@otter/mobile/native";
import { useQuery } from "@tanstack/react-query";

import { fake } from "@otter/otter-mail-mobile/extension-kit/core";
import { composeMailbox } from "./compose/compose-model.ts";
import type { Mailbox } from "./mailboxes.ts";

export type DraftFields = { to: string; cc: string; bcc: string; subject: string; body: string };
export type RecoveryDraft = {
  id: string;
  account: string;
  principal?: string;
  sender: { id: string; address: string };
  fields: DraftFields;
  bodyHtml: string;
  anchor: DraftAnchor;
  reply?: { id: string; threadId: string };
  mode?: "reply" | "replyAll" | "forward";
  updated: number;
};
const fields = S.Struct({
  to: S.String,
  cc: S.String,
  bcc: S.String,
  subject: S.String,
  body: S.String,
});
const legacyFile = S.Struct({
  id: S.String,
  filename: S.String,
  mimeType: S.String,
  size: S.Finite,
  file: S.optional(S.String),
  original: S.optional(S.Struct({ id: S.optional(S.String) })),
  messageID: S.optional(S.String),
  sourceMailbox: S.optional(S.String),
});
type LegacyFile = typeof legacyFile.Type;
const swiftDraft = S.Struct({
  draft: S.Struct({
    ...fields.fields,
    id: S.String,
    from: S.String,
    address: S.optional(S.String),
    threadID: S.optional(S.String),
    messageID: S.optional(S.String),
    files: S.optional(S.mutable(S.Array(legacyFile))),
  }),
  updated: S.Finite,
});
const isSwiftDraft = S.is(swiftDraft);
const readSwiftDraft = S.decodeUnknownSync(
  S.declare((v): v is typeof swiftDraft.Type => isSwiftDraft(v)),
);

type Record = RecoveryDraft & {
  attachments?: string;
  fingerprint?: string;
  legacyFiles?: LegacyFile[];
};

const isRecord = S.is(
  S.Struct({
    id: S.String,
    account: S.String,
    sender: S.Struct({ id: S.String, address: S.String }),
    fields,
    bodyHtml: S.String,
    anchor: S.Struct({
      sessionKey: S.String,
      draftId: S.NullOr(S.String),
      messageId: S.NullOr(S.String),
      revision: S.NullOr(S.String),
    }),
    updated: S.Finite,
    attachments: S.optional(S.String),
    legacyFiles: S.optional(S.Array(legacyFile)),
  }),
);
const readRecord = S.decodeUnknownSync(S.declare((v): v is Record => isRecord(v)));
const isFile = S.is(
  S.Struct({ name: S.String, mimeType: S.String, size: S.Finite, base64: S.String }),
);
const readFiles = S.decodeUnknownSync(
  S.mutable(S.Array(S.declare((v): v is ComposeAttachment => isFile(v)))),
);

const filesFor = (owner: string) =>
  appFiles(`mail-draft-recovery/${fake ? "fake" : "live"}/user-${encodeURIComponent(owner)}`);
const recordFile = (id: string) => `drafts/${id}.json`;
const allowedId = (id: string) => /^[a-f\d-]{36}$/i.test(id);
const decoder = new TextDecoder();
let writing = Promise.resolve();

function serialize(work: () => Promise<void>) {
  const next = writing.then(work);
  writing = next.catch(() => {});
  return next;
}

async function read<T>(
  decode: (value: unknown) => T,
  owner: string,
  path: string,
): Promise<T | null> {
  const bytes = await filesFor(owner).read(path);
  return bytes ? decode(JSON.parse(decoder.decode(bytes))) : null;
}

export function retainDraft(owner: string, draft: RecoveryDraft, files: ComposeAttachment[]) {
  return serialize(async () => {
    const store = filesFor(owner);
    const before = await read(readRecord, owner, recordFile(draft.id));
    const fingerprint = JSON.stringify(files.map(({ key, name, size }) => [key, name, size]));
    let attachments = fingerprint === before?.fingerprint ? before.attachments : undefined;
    if (!attachments && files.length) {
      attachments = `attachments/${draft.id}-${crypto.randomUUID()}.json`;
      await store.write(attachments, JSON.stringify(files));
    }
    await store.write(recordFile(draft.id), JSON.stringify({ ...draft, attachments, fingerprint }));
    if (before?.attachments && before.attachments !== attachments)
      await store.remove(before.attachments).catch(() => {});
  });
}

export function forgetDraft(owner: string, id: string) {
  return serialize(async () => {
    const store = filesFor(owner);
    const before = await read(readRecord, owner, recordFile(id));
    await store.remove(recordFile(id));
    if (before?.attachments) await store.remove(before.attachments).catch(() => {});
  });
}

export async function loadRecovery(owner: string, id: string, mailboxes: Mailbox[]) {
  if (!allowedId(id)) return null;
  await writing;
  const record = await read(readRecord, owner, recordFile(id));
  if (!record || !composeMailbox(mailboxes, undefined, record)) return null;
  const files = record.attachments
    ? await read(readFiles, owner, record.attachments)
    : await Promise.all(
        (record.legacyFiles ?? []).map(async (legacy): Promise<ComposeAttachment> => {
          const {
            id,
            filename: name,
            mimeType,
            size,
            file,
            original,
            messageID,
            sourceMailbox,
          } = legacy;
          if (file)
            return {
              key: id,
              name,
              mimeType,
              size,
              base64: await native.existingMailDraftAttachment(file, name),
            };
          if (!original?.id || !messageID)
            throw new Error("This draft’s attachment is no longer available.");
          const accountId = sourceMailbox ?? record.sender.id;
          // Swift recovery records don't identify the IMAP login that held this file.
          const source = mailboxes.find(
            ({ account }) =>
              account.id === accountId || account.email.toLowerCase() === accountId.toLowerCase(),
          );
          if (!source || source.account.imap)
            throw new Error("This draft’s attachment is no longer available.");
          const data = await mailApi.getAttachmentData({
            accountId: source.account.id,
            messageId: messageID,
            attachmentId: original.id,
          });
          return { key: id, name, mimeType, base64: data.base64, size: data.size };
        }),
      );
  if (!files) throw new Error("This draft’s attachments couldn’t be recovered.");
  return { record, files };
}

export const recoveriesKey = (owner: string) => ["mail:recoveries", owner];

async function importSwiftDrafts(owner: string) {
  const imported = `mail:swift-draft-recovery:${owner}`;
  if (fake || owner === "local" || host().storage.get(imported)) return;
  await serialize(async () => {
    if (host().storage.get(imported)) return;
    const store = filesFor(owner);
    for (const entry of await native.existingMailDrafts(owner)) {
      let saved: typeof swiftDraft.Type;
      try {
        saved = readSwiftDraft(JSON.parse(entry));
      } catch {
        continue;
      }
      const { draft, updated } = saved;
      if (!allowedId(draft.id)) continue;
      const path = recordFile(draft.id);
      if (await store.read(path)) continue;
      await store.write(
        path,
        JSON.stringify({
          id: draft.id,
          account: draft.address?.toLowerCase() ?? draft.from.toLowerCase(),
          sender: { id: draft.from.toLowerCase(), address: draft.address ?? draft.from },
          fields: {
            to: draft.to,
            cc: draft.cc,
            bcc: draft.bcc,
            subject: draft.subject,
            body: draft.body,
          },
          bodyHtml: "",
          anchor: {
            sessionKey: crypto.randomUUID(),
            draftId: null,
            messageId: draft.messageID ?? null,
            revision: null,
            threadId: draft.threadID,
          },
          ...(draft.threadID ? { mode: "reply" as const } : {}),
          updated: (updated + 978_307_200) * 1000,
          legacyFiles: draft.files,
        } satisfies Record),
      );
    }
    host().storage.set(imported, "true");
  });
}

export function useRecoveryOwner() {
  const account = useOtterAccount();
  return account ? (account.user?.id ?? "local") : null;
}

export function useRecoveries(owner: string | null, enabled: boolean) {
  return useQuery({
    queryKey: recoveriesKey(owner ?? ""),
    enabled: Boolean(owner && enabled),
    queryFn: async () => {
      await importSwiftDrafts(owner!);
      await writing;
      const paths = await filesFor(owner!).list("drafts");
      const entries = await Promise.all(
        paths.map(({ name }) => {
          const id = name.replace(/\.json$/, "");
          return allowedId(id) ? read(readRecord, owner!, recordFile(id)).catch(() => null) : null;
        }),
      );
      return entries
        .flatMap((entry) => (entry ? [entry] : []))
        .sort((a, b) => b.updated - a.updated);
    },
  });
}
