import type { SendResult } from "@otter/contracts/mail-operations";
import { UserError } from "../../runtime/logger.ts";
import { getKv, setKv } from "./sync-state.ts";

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
const read = (accountId: string): Receipt[] => JSON.parse(getKv(key(accountId)) ?? "[]");
const write = (accountId: string, receipts: Receipt[]) =>
  setKv(key(accountId), JSON.stringify(receipts.slice(-MAX_RECENT_DELIVERIES)));

function matching(receipts: Receipt[], session?: string, draftId?: string, revision?: string) {
  const composer =
    session && receipts.find((r) => r.session === session || r.observers?.includes(session));
  if (composer || !draftId) return composer || undefined;
  return receipts.findLast((r) => {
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
}

export function guardSubmittedDraft(
  accountId: string,
  session?: string,
  draftId?: string,
  revision?: string,
) {
  if (!session && !draftId) return false;
  const receipts = read(accountId);
  const known = matching(receipts, session, draftId, revision);
  if (!known) return false;
  // An editor can still have a delayed send queued after its save reports the draft gone.
  if (session && session !== known.session && !known.observers?.includes(session)) {
    known.observers = [...(known.observers ?? []), session].slice(-8);
    write(accountId, receipts);
  }
  return true;
}

export type DeliveryClaim = {
  linkDraft(draftId: string): void;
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
  sourceRevision?: string,
): { prior: Delivery } | DeliveryClaim {
  const receipts = read(accountId);
  const known = matching(receipts, session, draftId, sourceRevision);
  if (known) {
    if (known.digest !== digest) throw alreadySubmitted();
    return { prior: known.result };
  }
  const id = crypto.randomUUID();
  receipts.push({
    id,
    session,
    drafts: draftId ? [draftId] : [],
    source: draftId && sourceRevision ? { id: draftId, revision: sourceRevision } : undefined,
    digest,
    result: { status: "uncertain" },
  });
  write(accountId, receipts);
  return {
    // Outlook can replace a deleted draft or create one as part of a send.
    linkDraft(next) {
      if (next === draftId) return;
      const recent = read(accountId);
      const known = matching(recent, undefined, next);
      if (known?.id === id) return;
      if (known) throw alreadySubmitted();
      const receipt = recent.find((r) => r.id === id);
      if (!receipt) throw alreadySubmitted();
      receipt.drafts.push(next);
      write(accountId, recent);
    },
    // A refused submission releases its claim. A lost response keeps it.
    finish(result) {
      const recent = read(accountId);
      const index = recent.findIndex((r) => r.id === id);
      if (index < 0) return;
      if (result) recent[index].result = result;
      else recent.splice(index, 1);
      write(accountId, recent);
    },
  };
}

/** Restoring from review authorizes a new composer to send this draft. */
export function restoreDeliveryDraft(accountId: string, draftId: string) {
  const receipts = read(accountId);
  const receipt = receipts.find(
    (r) => r.drafts.includes(draftId) && r.result.status === "uncertain",
  );
  if (!receipt) return;
  receipt.drafts = receipt.drafts.filter((id) => id !== draftId);
  write(accountId, receipts);
}
