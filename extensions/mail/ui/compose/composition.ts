import { attachmentSignature } from "../../client/compose-attachments.ts";
import type { ComposeFields } from "./use-compose-fields";
import type { ComposeFiles } from "./use-compose-files";
import { hasRecipient, type MessageFields, type messageContent } from "./message";

type DraftOrigin = {
  kind: "draft";
  ready: boolean;
  retry?: () => void;
  draftId?: string | null;
  messageId: string;
  revision?: string;
  gone?: boolean;
  threadId?: string;
  replyTo?: string;
  prune: () => void;
};

export type Origin =
  | { kind: "new"; prefilled?: boolean }
  | {
      kind: "reply";
      subject: string;
      threadId: string;
      replyTo: string;
      ready: boolean;
      retry?: () => void;
    }
  | { kind: "forward"; subject: string; quote: () => string }
  | DraftOrigin;

type OriginDetails = {
  ready: boolean;
  retry?: () => void;
  inlineSubject?: string;
  threadId?: string;
  replyTo?: string;
  quote: () => string;
  saved?: DraftOrigin;
};

const NO_QUOTE = () => "";

export function originDetails(origin: Origin): OriginDetails {
  switch (origin.kind) {
    case "new":
      return { ready: true, quote: NO_QUOTE };
    case "forward":
      return { ready: true, inlineSubject: origin.subject, quote: origin.quote };
    case "reply":
      return { ...origin, inlineSubject: origin.subject, quote: NO_QUOTE };
    case "draft":
      return { ...origin, quote: NO_QUOTE, saved: origin };
  }
}

const isFilled = (value: string) => !!value.trim();

export const isAuthored = (fields: ComposeFields) => fields.authored ?? isFilled(fields.text);

export function hasUserContent(origin: Origin, fields: ComposeFields, attachments: ComposeFiles) {
  if (isAuthored(fields)) return true;
  const filesAreUsers = origin.kind !== "forward" || attachments.edited;
  if (attachments.files?.length && filesAreUsers) return true;
  const { to, cc, bcc, ccEdited } = fields.recipients;
  if (origin.kind !== "reply") return [to, cc, bcc, fields.subject].some(isFilled);
  return [fields.toEdited ? to : "", ccEdited ? cc : "", bcc].some(isFilled);
}

export function hasSendableContent(
  origin: Origin,
  fields: ComposeFields,
  attachments: ComposeFiles,
  subject: string,
) {
  if (origin.kind === "forward" || isAuthored(fields) || attachments.files?.length) return true;
  return origin.kind !== "reply" && isFilled(subject);
}

export function isAddressed(
  accountId: string | undefined,
  sender: { address: string; unavailable: boolean } | undefined,
  to: string,
) {
  return !!accountId && !!sender?.address && !sender.unavailable && hasRecipient(to);
}

export function withOnlyEnteredRecipients(
  content: ReturnType<typeof messageContent>,
  { toEdited, recipients }: ComposeFields,
) {
  return {
    ...content,
    to: toEdited ? content.to : "",
    cc: recipients.ccEdited ? content.cc : undefined,
  };
}

export function editSignal(
  accountId: string | undefined,
  message: MessageFields,
  { edits }: ComposeFields,
  { edited, files }: ComposeFiles,
) {
  if (!edits && !edited) return "";
  return JSON.stringify({
    accountId,
    ...message,
    edits,
    files: files && attachmentSignature(files),
  });
}

export function windowTitle({ subject, to, text }: MessageFields) {
  return subject.trim() || to.trim() || text.trim().slice(0, 40) || "New message";
}

export function windowPreview(fields: ComposeFields) {
  const [firstLine] = fields.text.trim().split("\n", 1);
  return (isAuthored(fields) ? firstLine : fields.recipients.to.trim()).slice(0, 60);
}

export function draftPointer({
  accountId,
  principal,
  draftId,
  messageId,
  sessionKey,
}: {
  accountId?: string;
  principal?: string;
  draftId?: string | null;
  messageId?: string | null;
  sessionKey?: string;
}) {
  if (!accountId) return undefined;
  if (draftId && messageId) return { accountId, principal, draftId, messageId };
  return sessionKey ? { accountId, principal, sessionKey } : undefined;
}
