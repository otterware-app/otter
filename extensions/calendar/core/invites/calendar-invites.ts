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

async function load(source: Source, messageId: string, cachedOnly: boolean) {
  const { accountId, calendar, mail } = source;
  calendar.assertActive();
  const detail =
    mail.cachedMessage(accountId, messageId) ??
    (cachedOnly ? null : await mail.fetchMessage(accountId, messageId));
  calendar.assertActive();
  if (!detail) return null;
  const part = detail.attachments.find(
    (a) => /text\/calendar|application\/ics/i.test(a.mimeType) || /\.ics$/i.test(a.filename),
  );
  if (!part) return null;
  if (cachedOnly) {
    const cached = await mail.hasCachedAttachment(accountId, messageId, part.id);
    calendar.assertActive();
    if (!cached) return null;
  }
  const { base64 } = await mail.getAttachmentData(accountId, messageId, part.id);
  calendar.assertActive();
  const parsed = parseInvitation(utf8Decode(fromBase64(base64)), accountId);
  return parsed && { source, detail, parsed };
}

type Loaded = NonNullable<Awaited<ReturnType<typeof load>>>;
type Version = Pick<InviteSummary, "start" | "end"> & { date: number };

async function summarize(
  { source, detail, parsed }: Loaded,
  cachedOnly: boolean,
): Promise<InviteSummary> {
  const { accountId, calendar, mail } = source;
  calendar.assertActive();
  const { invite } = parsed;
  let previous: Version | null = null;
  let superseded = false;
  if (invite.method !== "REPLY" && detail.threadId) {
    for (const row of mail.cachedThread(accountId, detail.threadId)) {
      if (row.id === detail.id || row.labelIds.includes("DRAFT")) continue;
      // Exchange updates keep the subject. Other messages are only inspected from cache.
      const local = cachedOnly || row.subject !== detail.subject;
      const sibling = await load(source, row.id, local).catch(() => null);
      // An unavailable sibling is optional. Losing the mailbox invalidates the entire result.
      calendar.assertActive();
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
}

async function lookup(loaded: Loaded): Promise<CalendarInvite> {
  const { calendar } = loaded.source;
  const invite = await summarize(loaded, false);
  calendar.assertActive();
  const added = calendar.added(invite.uid);
  let response = loaded.parsed.response;
  let calendarAccess = calendar.available;
  let inCalendar = false;
  let htmlLink = added?.htmlLink ?? null;
  if (!invite.reply) {
    try {
      const found = await calendar.find(invite.uid);
      calendar.assertActive();
      if (found) {
        inCalendar = true;
        response = found.response;
        htmlLink = found.htmlLink;
      }
    } catch (error) {
      calendar.assertActive();
      if (error instanceof NoCalendarAccess) calendarAccess = false;
      else logger.info("calendar", "event lookup failed", { error: String(error) });
    }
  }
  return { ...invite, response, calendarAccess, inCalendar, added: Boolean(added), htmlLink };
}

export async function readInvite(
  accountId: string,
  messageId: string,
  cachedOnly = false,
): Promise<InviteSummary | null> {
  const source = inviteSource(accountId);
  const loaded = await load(source, messageId, cachedOnly);
  source.calendar.assertActive();
  return loaded ? summarize(loaded, cachedOnly) : null;
}

export async function getInvite(
  accountId: string,
  messageId: string,
): Promise<CalendarInvite | null> {
  const source = inviteSource(accountId);
  const loaded = await load(source, messageId, false);
  source.calendar.assertActive();
  return loaded ? lookup(loaded) : null;
}

export async function respondToInvite(
  accountId: string,
  messageId: string,
  response: RsvpResponse,
) {
  const source = inviteSource(accountId);
  const loaded = await load(source, messageId, false);
  source.calendar.assertActive();
  if (!loaded) throw new Error("This message has no calendar invitation.");
  await source.calendar.respond(loaded.parsed.invite.uid, response);
  source.calendar.assertActive();
  logger.info("calendar", "rsvp", { response });
  return lookup(loaded);
}

export async function addInviteToCalendar(
  accountId: string,
  messageId: string,
  target: Destination,
) {
  const source = inviteSource(accountId, target);
  const loaded = await load(source, messageId, false);
  source.calendar.assertActive();
  if (!loaded) throw new Error("This message has no calendar invitation.");
  await source.calendar.add(loaded.parsed.invite.uid, eventInput(loaded.parsed));
  source.calendar.assertActive();
  logger.info("calendar", "invite added");
  return lookup(loaded);
}
