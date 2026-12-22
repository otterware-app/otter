import { recordKey } from "@otter/contracts/formats";
import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import * as Option from "effect/Option";
import {
  getSyncedPreference,
  onSyncedPreferenceChange,
  setSyncedPreference,
  type SyncedKey,
} from "@otter/client/preferences";
import { useSyncExternalStore } from "react";

export function usePreference(key: SyncedKey) {
  return useSyncExternalStore(onSyncedPreferenceChange, () => getSyncedPreference(key));
}

const mailboxIds = S.optional(S.Array(S.Unknown)).pipe(
  S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
);
const readArrangement = S.decodeUnknownSync(
  S.fromJsonString(
    S.StructWithRest(S.Struct({ order: mailboxIds, off: mailboxIds }), [
      S.Record(recordKey, S.Unknown),
    ]),
  ),
);
export type MailboxArrangement = { order: string[]; off: string[] };

export function useMailboxArrangement(): MailboxArrangement {
  const value = usePreference("mail:mailboxes");
  try {
    const saved = readArrangement(value ?? "{}");
    return {
      ...saved,
      order: saved.order?.filter((v) => typeof v === "string") ?? [],
      off: saved.off?.filter((v) => typeof v === "string") ?? [],
    };
  } catch {
    return { order: [], off: [] };
  }
}

export function setMailboxArrangement(arrangement: MailboxArrangement) {
  setSyncedPreference("mail:mailboxes", JSON.stringify(arrangement));
}

const fullWidthKey = "otter:full-width-messages";

export function useFullWidthMessages() {
  return usePreference(fullWidthKey) === "true";
}

export function setFullWidthMessages(value: boolean) {
  setSyncedPreference(fullWidthKey, String(value));
}
