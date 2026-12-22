import { z } from "zod";
import type { ApiMessage } from "./messages.ts";

// What Graph answers, read only as far as Otter uses it. It writes null for much it leaves out.
const maybe = <A>(value: z.ZodType<A>) => value.nullish().transform((v) => v ?? undefined);

const recipients = z
  .array(z.object({ emailAddress: z.object({ address: z.string().nullish() }).nullish() }))
  .nullish();

export const draft = z.object({
  id: z.string(),
  "@odata.etag": z.string().optional(),
  isDraft: z.boolean().nullish(),
  changeKey: z.string().nullish(),
  parentFolderId: z.string().nullish(),
  conversationId: z.string().nullish(),
  subject: z.string().nullish(),
  body: z.object({ content: z.string().nullish() }).nullish(),
  toRecipients: recipients,
  ccRecipients: recipients,
  bccRecipients: recipients,
});
export type DraftMessage = z.infer<typeof draft>;

export const found = z.object({ value: z.array(z.object({ id: z.string() })).optional() });

const mailbox = z.object({
  emailAddress: maybe(z.object({ name: maybe(z.string()), address: maybe(z.string()) })),
});
export const message: z.ZodType<ApiMessage> = z.object({
  id: z.string(),
  "@removed": maybe(z.object({ reason: maybe(z.string()) })),
  conversationId: maybe(z.string()),
  changeKey: maybe(z.string()),
  subject: maybe(z.string()),
  bodyPreview: maybe(z.string()),
  from: maybe(mailbox),
  sender: maybe(mailbox),
  toRecipients: maybe(z.array(mailbox)),
  ccRecipients: maybe(z.array(mailbox)),
  bccRecipients: maybe(z.array(mailbox)),
  replyTo: maybe(z.array(mailbox)),
  receivedDateTime: maybe(z.string()),
  lastModifiedDateTime: maybe(z.string()),
  createdDateTime: maybe(z.string()),
  sentDateTime: maybe(z.string()),
  isRead: maybe(z.boolean()),
  isDraft: maybe(z.boolean()),
  flag: maybe(z.object({ flagStatus: maybe(z.string()) })),
  importance: maybe(z.string()),
  categories: maybe(z.array(z.string())),
  hasAttachments: maybe(z.boolean()),
  parentFolderId: maybe(z.string()),
  internetMessageId: maybe(z.string()),
});
export const headers = z.object({
  internetMessageId: maybe(z.string()),
  internetMessageHeaders: maybe(z.array(z.object({ name: z.string(), value: z.string() }))),
});
export const webLink = z.object({ webLink: z.string().nullish() });
export const translatedIds = z.object({
  value: z.array(z.object({ sourceId: z.string(), targetId: z.string().nullish() })).optional(),
});

export const withId = z.object({ id: z.string() });
export const folder = z.object({
  id: z.string(),
  displayName: z.string(),
  childFolderCount: maybe(z.number()),
  unreadItemCount: maybe(z.number()),
  totalItemCount: maybe(z.number()),
});
export type ApiFolder = z.infer<typeof folder>;
export const category = z.object({
  id: z.string(),
  displayName: z.string(),
  color: maybe(z.string()),
});
export type MasterCategory = z.infer<typeof category>;
export const categories = z.object({ value: z.array(category).optional() });
