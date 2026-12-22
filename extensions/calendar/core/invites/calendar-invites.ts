import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { attempt, evaluate } from "@otter/runtime/effects";
import { logger, UserError } from "@otter/runtime/logger";
import { fromBase64, utf8Decode } from "@otter/shared/bytes";
import { resourceFor } from "@otter/runtime/connections/resources";
import { invitations } from "../invitations.ts";
import { NoCalendarAccess } from "../providers/provider.ts";
import type {
  CalendarInvite,
  InviteSummary,
  RsvpResponse,
} from "../../shared/invites/operations.ts";
import { parseInvitation, eventInput } from "./ics.ts";

type Destination = { accountId: string; calendarId?: string };
function inviteSource(accountId: string, target?: Destination) {
  const resource = resourceFor("mail");
  if (!resource?.invitations || !resource.enabled(accountId))
    throw new UserError("This mailbox is unavailable.");
  const calendar = target ? invitations(accountId, target) : invitations(accountId);
  return { accountId, calendar, mail: resource.invitations };
}
type Source = ReturnType<typeof inviteSource>;

const load = Effect.fnUntraced(function* (source: Source, messageId: string, cachedOnly: boolean) {
  const { accountId, calendar, mail } = source;
  yield* evaluate(calendar.assertActive);
  const detail =
    (yield* evaluate(() => mail.cachedMessage(accountId, messageId))) ??
    (cachedOnly ? null : yield* attempt(() => mail.fetchMessage(accountId, messageId)));
  yield* evaluate(calendar.assertActive);
  if (!detail) return null;
  const part = detail.attachments.find(
    (a) => /text\/calendar|application\/ics/i.test(a.mimeType) || /\.ics$/i.test(a.filename),
  );
  if (!part) return null;
  if (cachedOnly) {
    const cached = yield* attempt(() => mail.hasCachedAttachment(accountId, messageId, part.id));
    yield* evaluate(calendar.assertActive);
    if (!cached) return null;
  }
  const { base64 } = yield* attempt(() => mail.getAttachmentData(accountId, messageId, part.id));
  yield* evaluate(calendar.assertActive);
  const parsed = yield* evaluate(() => parseInvitation(utf8Decode(fromBase64(base64)), accountId));
  return parsed && { source, detail, parsed };
});

type Loaded = NonNullable<Effect.Success<ReturnType<typeof load>>>;
type Version = Pick<InviteSummary, "start" | "end"> & { date: number };

const summarize = Effect.fnUntraced(function* (
  { source, detail, parsed }: Loaded,
  cachedOnly: boolean,
): Effect.fn.Return<InviteSummary, Error> {
  const { accountId, calendar, mail } = source;
  yield* evaluate(calendar.assertActive);
  const { invite } = parsed;
  let previous: Version | null = null;
  let superseded = false;
  if (invite.method !== "REPLY" && detail.threadId) {
    for (const row of yield* evaluate(() => mail.cachedThread(accountId, detail.threadId))) {
      if (row.id === detail.id || row.labelIds.includes("DRAFT")) continue;
      // Exchange updates keep the subject. Other messages are only inspected from cache.
      const local = cachedOnly || row.subject !== detail.subject;
      const sibling = yield* load(source, row.id, local).pipe(Effect.orElseSucceed(() => null));
      // An unavailable sibling is optional. Losing the mailbox invalidates the entire result.
      yield* evaluate(calendar.assertActive);
      const other = sibling?.parsed.invite;
      if (!other || other.method === "REPLY" || other.uid !== invite.uid) continue;
      if (row.date > detail.date) superseded = true;
      else if (!previous || row.date > previous.date)
        previous = { date: row.date, start: other.start, end: other.end };
    }
  }
  return {
    ...invite,
    superseded,
    updated: previous !== null,
    movedFrom:
      previous && (previous.start !== invite.start || previous.end !== invite.end)
        ? { start: previous.start, end: previous.end }
        : null,
  };
});

const lookup = Effect.fnUntraced(function* (
  loaded: Loaded,
): Effect.fn.Return<CalendarInvite, Error> {
  const { calendar } = loaded.source;
  const invite = yield* summarize(loaded, false);
  yield* evaluate(calendar.assertActive);
  const added = yield* evaluate(() => calendar.added(invite.uid));
  let response = loaded.parsed.response;
  let calendarAccess = calendar.available;
  let inCalendar = false;
  let htmlLink = added?.htmlLink ?? null;
  if (!invite.reply) {
    const result = yield* Effect.result(calendar.find(invite.uid));
    yield* evaluate(calendar.assertActive);
    if (Result.isSuccess(result)) {
      const found = result.success;
      if (found) {
        inCalendar = true;
        response = found.response;
        htmlLink = found.htmlLink;
      }
    } else {
      const error = result.failure;
      if (error instanceof NoCalendarAccess) calendarAccess = false;
      else logger.info("calendar", "event lookup failed", { error: String(error) });
    }
  }
  return { ...invite, response, calendarAccess, inCalendar, added: Boolean(added), htmlLink };
});

export const readInvite = Effect.fnUntraced(function* (
  accountId: string,
  messageId: string,
  cachedOnly = false,
): Effect.fn.Return<InviteSummary | null, Error> {
  const source = yield* evaluate(() => inviteSource(accountId));
  const loaded = yield* load(source, messageId, cachedOnly);
  yield* evaluate(source.calendar.assertActive);
  return loaded ? yield* summarize(loaded, cachedOnly) : null;
});

export const getInvite = Effect.fnUntraced(function* (
  accountId: string,
  messageId: string,
): Effect.fn.Return<CalendarInvite | null, Error> {
  const source = yield* evaluate(() => inviteSource(accountId));
  const loaded = yield* load(source, messageId, false);
  yield* evaluate(source.calendar.assertActive);
  return loaded ? yield* lookup(loaded) : null;
});

export const respondToInvite = Effect.fnUntraced(function* (
  accountId: string,
  messageId: string,
  response: RsvpResponse,
) {
  const source = yield* evaluate(() => inviteSource(accountId));
  const loaded = yield* load(source, messageId, false);
  yield* evaluate(source.calendar.assertActive);
  if (!loaded) return yield* Effect.fail(new Error("This message has no calendar invitation."));
  yield* source.calendar.respond(loaded.parsed.invite.uid, response);
  yield* evaluate(source.calendar.assertActive);
  logger.info("calendar", "rsvp", { response });
  return yield* lookup(loaded);
});

export const addInviteToCalendar = Effect.fnUntraced(function* (
  accountId: string,
  messageId: string,
  target: Destination,
) {
  const source = yield* evaluate(() => inviteSource(accountId, target));
  const loaded = yield* load(source, messageId, false);
  yield* evaluate(source.calendar.assertActive);
  if (!loaded) return yield* Effect.fail(new Error("This message has no calendar invitation."));
  yield* source.calendar.add(
    loaded.parsed.invite.uid,
    yield* evaluate(() => eventInput(loaded.parsed)),
  );
  yield* evaluate(source.calendar.assertActive);
  logger.info("calendar", "invite added");
  return yield* lookup(loaded);
});
