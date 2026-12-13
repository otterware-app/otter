import {
  decodeEntities,
  useCapabilities,
  type MessageBodyInput,
  type MessageBodyOutput,
  type MessageNoteInput,
  type MessageNoteOutput,
  type MessageSummary,
  type MessageCardProps,
  type MessageDetail,
  type MailFeature,
} from "@otter/otter-web/extension-kit";
import { useQuery } from "@tanstack/react-query";
import { CalendarIcon, CheckIcon, CircleHelpIcon, XIcon } from "lucide-react";

import { invitesApi, type InviteReply, type InviteSummary, type RsvpResponse } from "./api";
import { InviteCard, formatWhen, inviteKey, requestRsvp, rsvpFromGoogleLink } from "./invite-card";

const calendarPart = (detail: MessageDetail) =>
  detail.attachments.find(
    (a) => /text\/calendar|application\/ics/i.test(a.mimeType) || /\.ics$/i.test(a.filename),
  );

const hasInvite = (detail: MessageDetail) => calendarPart(detail) !== undefined;

function InvitationCard({ accountId, summary, detail, onTrash }: MessageCardProps) {
  return hasInvite(detail) ? (
    <InviteCard accountId={accountId} messageId={summary.id} onAnswered={onTrash} />
  ) : null;
}

const isDraft = (summary: MessageSummary) => summary.labelIds.includes("DRAFT");

const ANSWERED: Record<RsvpResponse, { verb: string; Icon: typeof CheckIcon }> = {
  accepted: { verb: "accepted", Icon: CheckIcon },
  declined: { verb: "declined", Icon: XIcon },
  tentative: { verb: "said maybe", Icon: CircleHelpIcon },
};

function replyNote(reply: InviteReply, summary: MessageSummary) {
  const { verb, Icon } = ANSWERED[reply.response];
  const who = reply.you ? "You" : reply.name || summary.fromName || reply.email;
  // Exchange's body is the note typed with the answer, so its preview is too.
  const typed = reply.noteInBody ? decodeEntities(summary.snippet).trim() : "";
  const comment = reply.comment ?? (typed || null);
  return {
    icon: <Icon className="size-4" aria-hidden />,
    text: (
      <>
        <span className="text-foreground">{who}</span> {verb}
        {comment ? <> · “{comment}”</> : null}
      </>
    ),
  };
}

function earlierNote(invite: InviteSummary, summary: MessageSummary) {
  const who = summary.fromName || invite.organizer?.name || summary.fromEmail;
  const when = formatWhen(invite);
  return {
    icon: <CalendarIcon className="size-4" aria-hidden />,
    text: (
      <>
        <span className="text-foreground">{who}</span>{" "}
        {invite.updated ? "updated the invitation" : "sent the invitation"}
        {when ? <> · {when}</> : null}
      </>
    ),
  };
}

const readQuery = (accountId: string, messageId: string, cachedOnly: boolean) => ({
  queryKey: ["calendar-invite-read", accountId, messageId, cachedOnly ? "cached" : "full"],
  queryFn: () => invitesApi.readInvite(accountId, messageId, cachedOnly),
});

/**
 * An answer to an invitation, and an invitation a later message replaced, are one line in the
 * conversation. Folded, a message is read only from what's downloaded.
 */
function useMessageNote({
  accountId,
  summary,
  detail,
  enabled,
}: MessageNoteInput): MessageNoteOutput {
  const applies = enabled && (detail ? hasInvite(detail) : !isDraft(summary));
  const query = useQuery({ ...readQuery(accountId, summary.id, !detail), enabled: applies });
  if (!applies) return {};
  if (query.isPending) return { pending: true };
  const invite = query.data;
  if (invite?.reply) return { note: replyNote(invite.reply, summary) };
  if (invite?.superseded) return { note: earlierNote(invite, summary) };
  return {};
}

/** A current invitation's .ics is its card once it shows, when the card can put it in a calendar. */
function useMessageBody({ accountId, detail, enabled }: MessageBodyInput): MessageBodyOutput {
  const part = enabled && detail ? calendarPart(detail) : undefined;
  const { calendar } = useCapabilities(accountId);
  // The card's own query: the .ics stays until the card has something to show.
  const query = useQuery({
    queryKey: inviteKey(accountId, detail?.id ?? ""),
    queryFn: () => invitesApi.getCalendarInvite(accountId, detail!.id),
    staleTime: 60_000,
    enabled: part !== undefined && calendar,
  });
  const invite = query.data;
  return part && calendar && invite && !invite.reply && !invite.superseded
    ? { hiddenAttachmentIds: [part.id] }
    : {};
}

export default {
  id: "calendar-invites",
  name: "Calendar invites",
  keywords: "rsvp ics invitation accept decline tentative meeting",
  description: "Shows an invitation's event and answers it: Yes, Maybe or No.",
  messageCards: [InvitationCard],
  useMessageBody,
  useMessageNote,
  bodyLinks: {
    applies: hasInvite,
    answer: rsvpFromGoogleLink,
    open: (messageId, answer) => requestRsvp(messageId, answer as RsvpResponse),
  },
} satisfies MailFeature;
