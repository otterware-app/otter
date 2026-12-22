import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import type { GmailMessage, MimePart } from "./decode.ts";

// What Gmail answers, read only as far as Otter uses it.

const sent = S.Struct({ id: S.optional(S.String) });
const found = S.Struct({ messages: S.optional(S.mutable(S.Array(S.Struct({ id: S.String })))) });

const draft = S.Struct({
  id: S.String,
  message: S.optional(S.Struct({ id: S.optional(S.String) })),
});
const draftVersion = S.Struct({ message: draft.fields.message });
const drafts = S.Struct({
  drafts: S.optional(S.mutable(S.Array(draft))),
  nextPageToken: S.optional(S.String),
});
const savedDraft = S.Struct({
  id: S.String,
  message: S.optional(S.Struct({ id: S.optional(S.String), threadId: S.optional(S.String) })),
});

const header = S.Struct({ name: S.String, value: S.String });
// Most lists are complete. Apply decoding defaults only when Gmail omitted a value.
const headers = S.Union([
  S.mutable(S.Array(header)),
  S.mutable(
    S.Array(
      S.Struct({
        ...header.fields,
        value: header.fields.value.pipe(S.withDecodingDefault(Effect.succeed(""))),
      }),
    ),
  ),
]);

const mimePart: S.Codec<MimePart, unknown> = S.Struct({
  mimeType: S.optional(S.String),
  filename: S.optional(S.String),
  headers: S.optional(headers),
  body: S.optional(
    S.Struct({
      data: S.optional(S.String),
      attachmentId: S.optional(S.String),
      size: S.optional(S.Finite),
    }),
  ),
  parts: S.optional(S.mutable(S.Array(S.suspend(() => mimePart)))),
});
const message: S.Decoder<GmailMessage> = S.Struct({
  id: S.String,
  threadId: S.String,
  labelIds: S.optional(S.mutable(S.Array(S.String))),
  snippet: S.optional(S.String),
  internalDate: S.optional(S.String),
  payload: S.optional(mimePart),
});
const thread = S.Struct({ messages: S.optional(S.mutable(S.Array(message))) });
const attachment = S.Struct({ data: S.optional(S.String) });
const listing = S.Struct({
  messages: S.optional(S.mutable(S.Array(S.Struct({ id: S.String })))),
  nextPageToken: S.optional(S.String),
  resultSizeEstimate: S.optional(S.Finite),
});
const searchPage = S.Struct({
  ...listing.fields,
  messages: S.optional(S.mutable(S.Array(S.Struct({ id: S.String, threadId: S.String })))),
});

const label = S.Struct({ id: S.String, name: S.String, type: S.optional(S.String) });
const labels = S.Struct({ labels: S.optional(S.mutable(S.Array(label))) });
const labelDetail = S.Struct({
  messagesUnread: S.optional(S.Finite),
  messagesTotal: S.optional(S.Finite),
  color: S.optional(
    S.Struct({ backgroundColor: S.optional(S.String), textColor: S.optional(S.String) }),
  ),
});

const sendAs = S.Struct({
  sendAsEmail: S.String,
  isPrimary: S.optional(S.Boolean),
  signature: S.optional(S.String),
  verificationStatus: S.optional(S.String),
});
const sendAsList = S.Struct({ sendAs: S.optional(S.mutable(S.Array(sendAs))) });

export type DraftPage = typeof drafts.Type;
export const readSent = S.decodeUnknownEffect(sent);
export const readFound = S.decodeUnknownEffect(found);
export const readDraftVersion = S.decodeUnknownEffect(draftVersion);
export const readDrafts = S.decodeUnknownEffect(drafts);
export const readSavedDraft = S.decodeUnknownEffect(savedDraft);
export const readMessage = S.decodeUnknownEffect(message);
export const readThread = S.decodeUnknownEffect(thread);
export const readAttachment = S.decodeUnknownEffect(attachment);
export const readListing = S.decodeUnknownEffect(listing);
export const readSearchPage = S.decodeUnknownEffect(searchPage);
export const readLabel = S.decodeUnknownEffect(label);
export const readLabels = S.decodeUnknownEffect(labels);
export const readLabelDetail = S.decodeUnknownEffect(labelDetail);
export const readSendAs = S.decodeUnknownEffect(sendAs);
export const readSendAsList = S.decodeUnknownEffect(sendAsList);
