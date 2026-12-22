import { z } from "zod";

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
