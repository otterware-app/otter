import type { EventInput, RsvpResponse } from "@otter/contracts/calendar";
import * as Effect from "effect/Effect";
import { providerFor } from "../mail/providers/index.ts";
import { getKv, setKv } from "../mail/storage/mail-store.ts";
import { syncAccountSoon } from "./calendar-sync.ts";
import { events } from "./events.ts";
import { calendarSession } from "./session.ts";

type Destination = { accountId: string; calendarId?: string };
type Added = Destination & { eventId: string; htmlLink: string | null };

// Capture both owners before the extension fetches the message and its ICS attachment.
export function invitations(accountId: string, target?: Destination) {
  const source = calendarSession(accountId);
  const destination = target && calendarSession(target.accountId);
  const assertActive = () => {
    source.assertActive();
    destination?.assertActive();
  };
  const calendar = providerFor(accountId).calendar;
  const addedKey = (uid: string) => "invite-added:" + accountId + ":" + uid;
  return {
    assertActive,
    available: Boolean(calendar),
    async find(uid: string) {
      assertActive();
      const found = await calendar?.findEvent(accountId, uid);
      assertActive();
      return found;
    },
    async respond(uid: string, response: RsvpResponse) {
      assertActive();
      const answered = await calendar?.respond(accountId, uid, response);
      assertActive();
      if (!answered) throw new Error("This invitation isn't in your calendar.");
      syncAccountSoon(source, 0);
    },
    added(uid: string) {
      assertActive();
      const value = getKv(addedKey(uid));
      return value ? (JSON.parse(value) as Added) : null;
    },
    async add(uid: string, input: EventInput) {
      assertActive();
      if (!target || !destination) throw new Error("Choose a calendar to add the invitation to.");
      const provider = providerFor(target.accountId).calendar;
      if (!provider) throw new Error("This mailbox has no calendar.");
      const created = target.calendarId
        ? await Effect.runPromise(
            events.create({ ...target, calendarId: target.calendarId, input }),
          )
        : await provider.createEvent(target.accountId, input, false);
      assertActive();
      if (!target.calendarId) syncAccountSoon(destination, 0);
      const added: Added = { ...target, eventId: created.id, htmlLink: created.htmlLink };
      setKv(addedKey(uid), JSON.stringify(added));
    },
  };
}
