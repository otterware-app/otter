import * as S from "effect/Schema";
import type { SendResult } from "@otter/contracts/mail-operations";
import { UserError } from "@otter/runtime/logger";
import { getKv, setKv } from "@otter/runtime/connections/state";

export type Delivery = Exclude<SendResult, { status: "pending" }>;

type Receipt = {
  id: string;
  session?: string;
  observers?: string[];
  drafts: string[];
  source?: { id: string; revision: string };
  digest: string;
  result: Delivery;
};

const MAX_RECENT_DELIVERIES = 128;
const key = (accountId: string) => "deliveryReceipts:" + accountId;
const claimFields = S.Struct({
  session: S.optional(S.String),
  observers: S.optional(S.Array(S.String)),
  drafts: S.optional(S.Array(S.String)),
});
const isClaim = S.is(claimFields);
const validReceipt = S.is(
  S.Struct({
    ...claimFields.fields,
    id: S.String,
    drafts: S.Array(S.String),
    source: S.optional(S.Struct({ id: S.String, revision: S.String })),
    digest: S.String,
    result: S.Struct({
      status: S.Literals(["uncertain", "scheduled", "sent"]),
      messageId: S.optional(S.String),
    }),
  }),
);
const isReceipt = (value: unknown): value is Receipt => validReceipt(value);
const readReceipts = S.decodeUnknownSync(S.mutable(S.Array(S.Unknown)));
// Preserve unreadable entries. A matching claim from another version must still prevent a resend.
const read = (accountId: string, session?: string, draftId?: string) => {
  const items = readReceipts(JSON.parse(getKv(key(accountId)) ?? "[]"));
  for (const item of items) {
    if (!isClaim(item)) continue;
    const matchesSession =
      session && (item.session === session || item.observers?.includes(session));
    const matchesDraft = draftId && item.drafts?.includes(draftId);
    if ((matchesSession || matchesDraft) && !isReceipt(item)) throw alreadySubmitted();
  }
  return items;
};
const write = (accountId: string, receipts: unknown[]) =>
  setKv(key(accountId), JSON.stringify(receipts.slice(-MAX_RECENT_DELIVERIES)));

function observe(
  accountId: string,
  receipts: unknown[],
  session?: string,
  draftId?: string,
  revision?: string,
) {
  const knownReceipts = receipts.filter(isReceipt);
  const composer = session
    ? knownReceipts.findLast(
        (r) => r.session === session || (!draftId && r.observers?.includes(session)),
      )
    : undefined;
  if (composer || !draftId) return composer;
  const known = knownReceipts.findLast((r) => {
    if (!r.drafts.includes(draftId)) return false;
    // A confirmed copy may have left another editor's revision in Drafts.
    // The provider must verify that revision before any new save or send.
    return (
      !revision ||
      r.result.status === "uncertain" ||
      r.source?.id !== draftId ||
      r.source.revision === revision
    );
  });
  // An editor can still have a delayed send queued after a save or send drops its draft id.
  // An explicit id takes precedence when a draft has been restored from review.
  if (known && session && !known.observers?.includes(session)) {
    known.observers = [...(known.observers ?? []), session].slice(-8);
    write(accountId, receipts);
  }
  return known;
}

export function guardSubmittedDraft(
  accountId: string,
  session?: string,
  draftId?: string,
  revision?: string,
) {
  if (!session && !draftId) return false;
  return !!observe(accountId, read(accountId, session, draftId), session, draftId, revision);
}

export type DeliveryClaim = {
  linkDraft(draftId: string, sourceRevision?: string): void;
  finish(result?: Delivery): void;
};

const alreadySubmitted = () =>
  new UserError(
    "This draft was already submitted. Check Sent and Scheduled before sending another copy.",
  );

// Persist uncertainty *before* submitting. A process killed between sending and recording
// the response must never treat the same composer or provider draft as another submission.
export function claimDelivery(
  accountId: string,
  session: string | undefined,
  draftId: string | undefined,
  digest: string,
  expectRevision?: string,
): { prior: Delivery } | DeliveryClaim {
  const receipts = read(accountId, session, draftId);
  const known = observe(accountId, receipts, session, draftId, expectRevision);
  if (known) {
    if (known.digest !== digest) throw alreadySubmitted();
    return { prior: known.result };
  }
  const id = crypto.randomUUID();
  receipts.push({
    id,
    session,
    drafts: draftId ? [draftId] : [],
    digest,
    result: { status: "uncertain" },
  });
  write(accountId, receipts);
  return {
    // Outlook can replace a deleted draft or create one as part of a send.
    linkDraft(next, sourceRevision) {
      if (next === draftId) return;
      const recent = read(accountId, undefined, next);
      const entries = recent.filter(isReceipt);
      const known = entries.findLast((r) => r.drafts.includes(next));
      if (known?.id === id) return;
      if (known) throw alreadySubmitted();
      const receipt = entries.find((r) => r.id === id);
      if (!receipt) throw alreadySubmitted();
      if (draftId && sourceRevision) receipt.source = { id: draftId, revision: sourceRevision };
      receipt.drafts.push(next);
      write(accountId, recent);
    },
    // A refused submission releases its claim. A lost response keeps it.
    finish(result) {
      const recent = read(accountId);
      const index = recent.findIndex((r) => isReceipt(r) && r.id === id);
      const receipt = recent[index];
      if (!isReceipt(receipt)) return;
      if (result) receipt.result = result;
      else recent.splice(index, 1);
      write(accountId, recent);
    },
  };
}

/** Restoring from review authorizes a new composer to send this draft. */
export function restoreDeliveryDraft(accountId: string, draftId: string) {
  const receipts = read(accountId);
  const receipt = receipts
    .filter(isReceipt)
    .find((r) => r.drafts.includes(draftId) && r.result.status === "uncertain");
  if (!receipt) return;
  receipt.drafts = receipt.drafts.filter((id) => id !== draftId);
  write(accountId, receipts);
}
