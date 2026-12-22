import * as G from "effect/SchemaGetter";
import * as S from "effect/Schema";
import type { ApiMessage } from "./messages.ts";

// What Graph answers, read only as far as Otter uses it. It writes null for much it leaves out.
const absent = S.Null.pipe(
  S.decodeTo(S.Undefined, {
    decode: G.transform(() => undefined),
    encode: G.transform(() => null),
  }),
);
export const maybe = <A extends S.Top>(value: A) => S.optional(S.Union([value, absent]));

const recipients = S.optional(
  S.NullOr(
    S.mutable(
      S.Array(
        S.Struct({
          emailAddress: S.optional(S.NullOr(S.Struct({ address: S.optional(S.NullOr(S.String)) }))),
        }),
      ),
    ),
  ),
);

export const draft = S.Struct({
  id: S.String,
  "@odata.etag": S.optional(S.String),
  isDraft: S.optional(S.NullOr(S.Boolean)),
  changeKey: S.optional(S.NullOr(S.String)),
  parentFolderId: S.optional(S.NullOr(S.String)),
  conversationId: S.optional(S.NullOr(S.String)),
  subject: S.optional(S.NullOr(S.String)),
  body: S.optional(S.NullOr(S.Struct({ content: S.optional(S.NullOr(S.String)) }))),
  toRecipients: recipients,
  ccRecipients: recipients,
  bccRecipients: recipients,
});
export type DraftMessage = typeof draft.Type;

export const found = S.Struct({
  value: S.optional(S.mutable(S.Array(S.Struct({ id: S.String })))),
});

const mailbox = S.Struct({
  emailAddress: maybe(S.Struct({ name: maybe(S.String), address: maybe(S.String) })),
});
export const message: S.Decoder<ApiMessage> = S.Struct({
  id: S.String,
  "@removed": maybe(S.Struct({ reason: maybe(S.String) })),
  conversationId: maybe(S.String),
  changeKey: maybe(S.String),
  subject: maybe(S.String),
  bodyPreview: maybe(S.String),
  from: maybe(mailbox),
  sender: maybe(mailbox),
  toRecipients: maybe(S.mutable(S.Array(mailbox))),
  ccRecipients: maybe(S.mutable(S.Array(mailbox))),
  bccRecipients: maybe(S.mutable(S.Array(mailbox))),
  replyTo: maybe(S.mutable(S.Array(mailbox))),
  receivedDateTime: maybe(S.String),
  lastModifiedDateTime: maybe(S.String),
  createdDateTime: maybe(S.String),
  sentDateTime: maybe(S.String),
  isRead: maybe(S.Boolean),
  isDraft: maybe(S.Boolean),
  flag: maybe(S.Struct({ flagStatus: maybe(S.String) })),
  importance: maybe(S.String),
  categories: maybe(S.mutable(S.Array(S.String))),
  hasAttachments: maybe(S.Boolean),
  parentFolderId: maybe(S.String),
  internetMessageId: maybe(S.String),
});
export const headers = S.Struct({
  internetMessageId: maybe(S.String),
  internetMessageHeaders: maybe(S.mutable(S.Array(S.Struct({ name: S.String, value: S.String })))),
});
export const webLink = S.Struct({ webLink: S.optional(S.NullOr(S.String)) });
export const translatedIds = S.Struct({
  value: S.optional(
    S.mutable(S.Array(S.Struct({ sourceId: S.String, targetId: S.optional(S.NullOr(S.String)) }))),
  ),
});

export const withId = S.Struct({ id: S.String });
export const folder = S.Struct({
  id: S.String,
  displayName: S.String,
  childFolderCount: maybe(S.Finite),
  unreadItemCount: maybe(S.Finite),
  totalItemCount: maybe(S.Finite),
});
export type ApiFolder = typeof folder.Type;
export const category = S.Struct({
  id: S.String,
  displayName: S.String,
  color: maybe(S.String),
});
export type MasterCategory = typeof category.Type;
export const categories = S.Struct({ value: S.optional(S.mutable(S.Array(category))) });
