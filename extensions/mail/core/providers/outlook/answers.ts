import { z } from "zod";

// What Graph answers about a draft, read only as far as Otter uses it.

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
