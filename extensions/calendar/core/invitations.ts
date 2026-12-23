import { recordKey } from "@otter/contracts/formats";
import * as S from "effect/Schema";
import { calendarValue } from "./providers/provider.ts";
import { OperationFailed } from "@otter/contracts/failures";
import type { EventInput, RsvpResponse } from "@otter/contracts/calendar";
import * as Effect from "effect/Effect";
import { calendarProvider } from "./providers/index.ts";
import { getKv, setKv } from "@otter/runtime/connections/state";
import { syncAccountSoon } from "./calendar-sync.ts";
import { events } from "./events.ts";
import { calendarSession } from "./session.ts";

type Destination = { accountId: string; calendarId?: string };
const addedEvent = S.StructWithRest(
  S.Struct({
    accountId: S.String,
    calendarId: S.optional(S.String),
    eventId: S.String,
    htmlLink: S.NullOr(S.String),
  }),
  [S.Record(recordKey, S.Unknown)],
);
type Added = typeof addedEvent.Type;
const readAddedEvent = S.decodeUnknownEffect(S.fromJsonString(addedEvent));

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
      yield* calendarValue(assertActive);
      const found = calendar ? yield* calendar.findEvent(accountId, uid) : undefined;
      yield* calendarValue(assertActive);
      return found;
    }),
    respond: Effect.fnUntraced(function* (uid: string, response: RsvpResponse) {
      yield* calendarValue(assertActive);
      const answered = calendar && (yield* calendar.respond(accountId, uid, response));
      yield* calendarValue(assertActive);
      if (!answered)
        return yield* Effect.fail(
          new OperationFailed({ message: "This invitation isn't in your calendar." }),
        );
      yield* syncAccountSoon(source, 0);
    }, Effect.uninterruptible),
    added: Effect.fnUntraced(function* (uid: string) {
      yield* calendarValue(assertActive);
      const value = yield* getKv(addedKey(uid));
      return value ? yield* readAddedEvent(value) : null;
    }),
    add: Effect.fnUntraced(function* (uid: string, input: EventInput) {
      yield* calendarValue(assertActive);
      if (!target || !destination)
        return yield* Effect.fail(
          new OperationFailed({ message: "Choose a calendar to add the invitation to." }),
        );
      const provider = calendarProvider(target.accountId);
      if (!provider)
        return yield* Effect.fail(
          new OperationFailed({ message: "This mailbox has no calendar." }),
        );
      const created = target.calendarId
        ? yield* events.create({ ...target, calendarId: target.calendarId, input })
        : yield* provider.createEvent(target.accountId, input, false);
      yield* calendarValue(assertActive);
      if (!target.calendarId) yield* syncAccountSoon(destination, 0);
      const added: Added = { ...target, eventId: created.id, htmlLink: created.htmlLink };
      yield* setKv(addedKey(uid), JSON.stringify(added));
    }, Effect.uninterruptible),
  };
}
