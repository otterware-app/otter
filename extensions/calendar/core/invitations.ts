import { evaluate } from "@otter/runtime/effects";
import { z } from "zod";
import type { EventInput, RsvpResponse } from "@otter/contracts/calendar";
import * as Effect from "effect/Effect";
import { calendarProvider } from "./providers/index.ts";
import { getKv, setKv } from "@otter/runtime/connections/state";
import { syncAccountSoon } from "./calendar-sync.ts";
import { events } from "./events.ts";
import { calendarSession } from "./session.ts";

type Destination = { accountId: string; calendarId?: string };
const addedEvent = z.looseObject({
  accountId: z.string(),
  calendarId: z.string().optional(),
  eventId: z.string(),
  htmlLink: z.string().nullable(),
});
type Added = z.infer<typeof addedEvent>;

// Capture both owners before the extension fetches the message and its ICS attachment.
export function invitations(accountId: string, target?: Destination) {
  const source = calendarSession(accountId);
  const destination = target && calendarSession(target.accountId);
  const assertActive = () => {
    source.assertActive();
    destination?.assertActive();
  };
  const calendar = calendarProvider(accountId);
  const addedKey = (uid: string) => "invite-added:" + accountId + ":" + uid;
  return {
    assertActive,
    available: Boolean(calendar),
    find: Effect.fnUntraced(function* (uid: string) {
      yield* evaluate(assertActive);
      const found = calendar ? yield* calendar.findEvent(accountId, uid) : undefined;
      yield* evaluate(assertActive);
      return found;
    }),
    respond: Effect.fnUntraced(function* (uid: string, response: RsvpResponse) {
      yield* evaluate(assertActive);
      const answered = calendar && (yield* calendar.respond(accountId, uid, response));
      yield* evaluate(assertActive);
      if (!answered)
        return yield* Effect.fail(new Error("This invitation isn't in your calendar."));
      syncAccountSoon(source, 0);
    }, Effect.uninterruptible),
    added(uid: string) {
      assertActive();
      const value = getKv(addedKey(uid));
      return value ? addedEvent.parse(JSON.parse(value)) : null;
    },
    add: Effect.fnUntraced(function* (uid: string, input: EventInput) {
      yield* evaluate(assertActive);
      if (!target || !destination)
        return yield* Effect.fail(new Error("Choose a calendar to add the invitation to."));
      const provider = calendarProvider(target.accountId);
      if (!provider) return yield* Effect.fail(new Error("This mailbox has no calendar."));
      const created = target.calendarId
        ? yield* events.create({ ...target, calendarId: target.calendarId, input })
        : yield* provider.createEvent(target.accountId, input, false);
      yield* evaluate(assertActive);
      if (!target.calendarId) syncAccountSoon(destination, 0);
      const added: Added = { ...target, eventId: created.id, htmlLink: created.htmlLink };
      yield* evaluate(() => setKv(addedKey(uid), JSON.stringify(added)));
    }, Effect.uninterruptible),
  };
}
