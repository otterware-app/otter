import type * as Effect from "effect/Effect";
import { answering } from "@otter/runtime/testing";

const ANSWERED_WITH_EFFECTS = [
  "sync",
  "backfill",
  "watchViaRelay",
  "removeAccount",
  "listLabels",
  "getSummaries",
  "getMessage",
  "getThread",
  "webLink",
  "fetchAttachment",
  "getReplyHeaders",
  "getUnsubscribeHeaders",
  "listIds",
  "search",
  "modifyMessage",
  "modifyThread",
  "trashMessage",
  "trashThread",
  "untrashMessage",
  "untrashThread",
  "markRead",
  "deleteForever",
  "emptyFolder",
  "createLabel",
  "updateLabel",
  "deleteLabel",
  "send",
  "sendDraft",
  "sendRaw",
  "scheduleSend",
  "cancelScheduledSend",
  "saveDraft",
  "deleteDraft",
  "getDraftVersion",
  "getDraftRevision",
  "findDraftId",
  "sendAs",
] as const;

type Answering<T> = {
  [K in keyof T]: K extends (typeof ANSWERED_WITH_EFFECTS)[number]
    ? T[K] extends (...args: infer P) => PromiseLike<infer A>
      ? (...args: P) => Effect.Effect<A, Error>
      : T[K]
    : T[K];
};

/** A mail provider that is a test's promises, answering as the operations expect it. */
export function mailProvider<T extends object>(provider: T): Answering<T> {
  const doubles = provider as Partial<Record<string, (...args: never[]) => PromiseLike<unknown>>>;
  const answers = ANSWERED_WITH_EFFECTS.flatMap((name) => {
    const double = doubles[name];
    return double ? [[name, answering(double)] as const] : [];
  });
  return { ...provider, ...Object.fromEntries(answers) } as Answering<T>;
}
