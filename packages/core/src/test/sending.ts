import { answering } from "@otter/runtime/testing";

const ANSWERED_WITH_EFFECTS = [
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
] as const;

type Doubles = Partial<
  Record<(typeof ANSWERED_WITH_EFFECTS)[number], (...args: never[]) => PromiseLike<unknown>>
>;

/** A mail provider whose sending is a test's promises, read as the operations expect it. */
export function sendingWith<T extends Doubles>(provider: T) {
  const doubles: Doubles = provider;
  const sending = ANSWERED_WITH_EFFECTS.flatMap((name) => {
    const double = doubles[name];
    return double ? [[name, answering(double)] as const] : [];
  });
  return { ...provider, ...Object.fromEntries(sending) };
}
