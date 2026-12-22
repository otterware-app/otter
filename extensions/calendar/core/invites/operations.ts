import * as Effect from "effect/Effect";
import type { ExtensionOperations } from "@otter/runtime/extensions";
import type { InvitationCalls } from "../../shared/invites/operations.ts";
import { addInviteToCalendar, getInvite, readInvite, respondToInvite } from "./calendar-invites.ts";

const str = (v: unknown) => (typeof v === "string" ? v : "");

export const operations = {
  "calendar:getInvite": (p) =>
    Effect.suspend(() => {
      const accountId = str(p?.accountId);
      const messageId = str(p?.messageId);
      if (!accountId || !messageId)
        return Effect.fail(new Error("accountId and messageId are required."));
      return getInvite(accountId, messageId);
    }),
  "calendar:readInvite": (p) =>
    Effect.suspend(() => {
      const accountId = str(p?.accountId);
      const messageId = str(p?.messageId);
      if (!accountId || !messageId)
        return Effect.fail(new Error("accountId and messageId are required."));
      return readInvite(accountId, messageId, p?.cachedOnly === true);
    }),
  "calendar:respond": (p) =>
    Effect.suspend(() => {
      const accountId = str(p?.accountId);
      const messageId = str(p?.messageId);
      const response = p?.response;
      if (
        !accountId ||
        !messageId ||
        (response !== "accepted" && response !== "declined" && response !== "tentative")
      )
        return Effect.fail(new Error("accountId, messageId and a valid response are required."));
      return respondToInvite(accountId, messageId, response);
    }),
  "calendar:addInvite": (p) =>
    Effect.suspend(() => {
      const accountId = str(p?.accountId);
      const messageId = str(p?.messageId);
      const targetAccountId = str(p?.targetAccountId);
      if (!accountId || !messageId || !targetAccountId)
        return Effect.fail(new Error("accountId, messageId and targetAccountId are required."));
      return addInviteToCalendar(accountId, messageId, {
        accountId: targetAccountId,
        calendarId: str(p?.calendarId) || undefined,
      });
    }),
} satisfies ExtensionOperations<InvitationCalls>;
