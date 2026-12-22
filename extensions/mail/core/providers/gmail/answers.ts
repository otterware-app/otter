import { z } from "zod";
import type { GmailMessage, MimePart } from "./decode.ts";

// What Gmail answers, read only as far as Otter uses it.

export const sent = z.object({ id: z.string().optional() });
export const found = z.object({ messages: z.array(z.object({ id: z.string() })).optional() });

const draft = z.object({
  id: z.string(),
  message: z.object({ id: z.string().optional() }).optional(),
});
export const draftVersion = draft.pick({ message: true });
export const drafts = z.object({
  drafts: z.array(draft).optional(),
  nextPageToken: z.string().optional(),
});
export const savedDraft = z.object({
  id: z.string(),
  message: z.object({ id: z.string().optional(), threadId: z.string().optional() }).optional(),
});

const mimePart: z.ZodType<MimePart> = z.object({
  mimeType: z.string().optional(),
  filename: z.string().optional(),
  headers: z.array(z.object({ name: z.string(), value: z.string().default("") })).optional(),
  body: z
    .object({
      data: z.string().optional(),
      attachmentId: z.string().optional(),
      size: z.number().optional(),
    })
    .optional(),
  get parts() {
    return z.array(mimePart).optional();
  },
});
export const message: z.ZodType<GmailMessage> = z.object({
  id: z.string(),
  threadId: z.string(),
  labelIds: z.array(z.string()).optional(),
  snippet: z.string().optional(),
  internalDate: z.string().optional(),
  payload: mimePart.optional(),
});
export const thread = z.object({ messages: z.array(message).optional() });
export const attachment = z.object({ data: z.string().optional() });
export const listing = z.object({
  messages: z.array(z.object({ id: z.string() })).optional(),
  nextPageToken: z.string().optional(),
  resultSizeEstimate: z.number().optional(),
});
export const searchPage = listing.extend({
  messages: z.array(z.object({ id: z.string(), threadId: z.string() })).optional(),
});

export const label = z.object({ id: z.string(), name: z.string(), type: z.string().optional() });
export const labels = z.object({ labels: z.array(label).optional() });
export const labelDetail = z.object({
  messagesUnread: z.number().optional(),
  messagesTotal: z.number().optional(),
  color: z
    .object({ backgroundColor: z.string().optional(), textColor: z.string().optional() })
    .optional(),
});

export const sendAs = z.object({
  sendAsEmail: z.string(),
  isPrimary: z.boolean().optional(),
  signature: z.string().optional(),
  verificationStatus: z.string().optional(),
});
export const sendAsList = z.object({ sendAs: z.array(sendAs).optional() });
