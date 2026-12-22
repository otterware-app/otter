import type { z } from "zod";
import * as Effect from "effect/Effect";
import { evaluate } from "@otter/runtime/effects";
import { mailActivity } from "../../activity.ts";
import { mailboxSession } from "@otter/runtime/connections/session";
import { DraftChanged } from "../provider.ts";
import * as answers from "./answers.ts";
import { GmailApiError } from "./errors.ts";
import { askGmail, tellGmail } from "./request.ts";

type DraftId = { draftId: string; messageId: string };

const isGone = (error: Error) => error instanceof GmailApiError && error.status === 404;

export const getDraftVersion = (accountId: string, draftId: string) =>
  askGmail(answers.draftVersion, accountId, `/drafts/${draftId}?format=minimal`).pipe(
    Effect.map(({ message }) => message?.id ?? null),
    Effect.catchIf(isGone, () => Effect.succeed(null)),
  );

/** Reads the drafts a page at a time, until `read` has what it wants or there are no more. */
const eachPage = Effect.fnUntraced(function* <A>(
  accountId: string,
  read: (page: z.infer<typeof answers.drafts>) => A | undefined,
) {
  const owner = mailActivity(accountId);
  const seen = new Set<string>();
  let pageToken: string | undefined;
  do {
    yield* evaluate(owner.assertActive);
    const query = new URLSearchParams({ maxResults: "100" });
    if (pageToken) {
      seen.add(pageToken);
      query.set("pageToken", pageToken);
    }
    const page: z.infer<typeof answers.drafts> = yield* askGmail(
      answers.drafts,
      accountId,
      `/drafts?${query}`,
    );
    yield* evaluate(owner.assertActive);
    pageToken = page.nextPageToken;
    if (pageToken && seen.has(pageToken))
      return yield* Effect.fail(new Error("Gmail repeated a page token."));
    const wanted = read(page);
    if (wanted !== undefined) return wanted;
  } while (pageToken);
});

export const listDraftIds = Effect.fnUntraced(function* (accountId: string) {
  const drafts: DraftId[] = [];
  let pages = 0;
  let complete = true;
  yield* eachPage(accountId, (page) => {
    for (const { id, message } of page.drafts ?? []) {
      if (message?.id) drafts.push({ draftId: id, messageId: message.id });
      else complete = false;
    }
    // A short page may still have a continuation. A partial list proves presence only.
    if (++pages < 5 || !page.nextPageToken) return;
    complete = false;
    return "enough";
  });
  return { drafts, complete };
});

export const findDraftIdByMessageId = (accountId: string, messageId: string) =>
  Effect.map(
    eachPage(accountId, (page) => page.drafts?.find((d) => d.message?.id === messageId)?.id),
    (id) => id ?? null,
  );

export const deleteDraft = Effect.fnUntraced(function* (
  accountId: string,
  draftId: string,
  expectRevision?: string,
): Effect.fn.Return<{ messageId?: string }, Error | DraftChanged> {
  const owner = mailboxSession(accountId);
  const messageId = yield* getDraftVersion(accountId, draftId);
  yield* evaluate(owner.assertActive);
  if (expectRevision && messageId !== expectRevision) return yield* new DraftChanged();
  yield* tellGmail(accountId, `/drafts/${draftId}`, { method: "DELETE" });
  return { messageId: messageId ?? undefined };
});
