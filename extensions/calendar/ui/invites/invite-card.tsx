import {
  mailApi,
  useCapabilities,
  useDefaultCalendar,
  openLink,
  isModClick,
} from "@otter/otter-web/extension-kit";
import { toast } from "@otter/ui/components/toast";
import { useEffect, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CalendarIcon,
  CalendarPlusIcon,
  CheckIcon,
  ExternalLinkIcon,
  MapPinIcon,
} from "lucide-react";
import { Button, IconButton } from "@otter/ui/components/button";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import { invitesApi, type CalendarInvite, type RsvpResponse } from "./api";

export const inviteKey = (accountId: string, messageId: string) => [
  "calendar-invite",
  accountId,
  messageId,
];

export function rsvpFromGoogleLink(url: string): RsvpResponse | null {
  if (!/calendar\.google\.com\/calendar\/.*action=RESPOND/i.test(url)) return null;
  const rst = url.match(/[?&]rst=(\d)/)?.[1];
  return rst === "1" ? "accepted" : rst === "2" ? "declined" : rst === "3" ? "tentative" : null;
}

const listeners = new Set<(messageId: string, response: RsvpResponse) => void>();
export function requestRsvp(messageId: string, response: RsvpResponse): void {
  for (const l of listeners) l(messageId, response);
}

type When = { start: string | null; end: string | null; allDay: boolean };

export function formatWhen(invite: When): string | null {
  if (!invite.start) return null;
  const start = new Date(invite.allDay ? `${invite.start}T00:00:00` : invite.start);
  const end = invite.end ? new Date(invite.allDay ? `${invite.end}T00:00:00` : invite.end) : null;
  const day = (d: Date) =>
    d.toLocaleDateString(undefined, {
      weekday: "short",
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  const time = (d: Date) => d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (invite.allDay) {
    // DTEND of an all-day event is exclusive.
    const last = end ? new Date(end.getTime() - 86_400_000) : start;
    return last > start ? `${day(start)} – ${day(last)}` : day(start);
  }
  if (!end) return `${day(start)}, ${time(start)}`;
  return start.toDateString() === end.toDateString()
    ? `${day(start)}, ${time(start)} – ${time(end)}`
    : `${day(start)}, ${time(start)} – ${day(end)}, ${time(end)}`;
}

const CHOICES: { value: RsvpResponse; label: string }[] = [
  { value: "accepted", label: "Yes" },
  { value: "declined", label: "No" },
  { value: "tentative", label: "Maybe" },
];

const DONE: Record<RsvpResponse, string> = {
  accepted: "You're going",
  declined: "You declined",
  tentative: "You might go",
};

export function InviteCard({
  accountId,
  messageId,
  onAnswered,
}: {
  accountId: string;
  messageId: string;
  /** Answered: the invitation goes to Trash, as Outlook does (its calendar keeps the event). */
  onAnswered?: () => void;
}) {
  const qc = useQueryClient();
  const { calendar } = useCapabilities(accountId);
  const target = useDefaultCalendar();
  const query = useQuery({
    queryKey: inviteKey(accountId, messageId),
    queryFn: () => invitesApi.getCalendarInvite(accountId, messageId),
    staleTime: 60_000,
  });
  const invite = query.data;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const respond = useMutation({
    mutationFn: (response: RsvpResponse) =>
      invitesApi.respondToInvite(accountId, messageId, response),
    onMutate: async (response) => {
      await qc.cancelQueries({ queryKey: inviteKey(accountId, messageId) });
      const previous = qc.getQueryData<CalendarInvite | null>(inviteKey(accountId, messageId));
      if (previous) qc.setQueryData(inviteKey(accountId, messageId), { ...previous, response });
      return { previous };
    },
    onSuccess: (next, response) => {
      if (next) qc.setQueryData(inviteKey(accountId, messageId), next);
      toast.success(DONE[response]);
      // Once the reader moved on, trashing through it would advance from where the user went.
      if (mounted.current) onAnswered?.();
      else
        void mailApi
          .trashMessage(accountId, messageId)
          .catch(() => toast.error("Couldn't move the invitation to Trash"));
    },
    onError: (error, _response, context) => {
      if (context?.previous) qc.setQueryData(inviteKey(accountId, messageId), context.previous);
      toast.error(
        `Couldn't send your answer: ${error instanceof Error ? error.message : String(error)}`,
      );
    },
  });

  const add = useMutation({
    mutationFn: () => invitesApi.addInvite(accountId, messageId, target!),
    onSuccess: (next) => {
      if (next) qc.setQueryData(inviteKey(accountId, messageId), next);
      toast.success("Added to your calendar");
    },
    onError: (error) =>
      toast.error(
        `Couldn't add it to your calendar: ${error instanceof Error ? error.message : String(error)}`,
      ),
  });

  useEffect(() => {
    const onRequest = (id: string, response: RsvpResponse) => {
      if (id !== messageId || respond.isPending) return;
      if (invite?.inCalendar) respond.mutate(response);
      else toast.error("This invitation isn't in your calendar.");
    };
    listeners.add(onRequest);
    return () => {
      listeners.delete(onRequest);
    };
  }, [messageId, respond, invite?.inCalendar]);

  if (!invite || invite.reply || invite.superseded) return null;
  const when = formatWhen(invite);
  const was = invite.movedFrom ? formatWhen({ ...invite.movedFrom, allDay: invite.allDay }) : null;
  const answered = invite.response !== "needsAction" ? invite.response : null;

  return (
    <div className="mb-4 flex flex-col gap-3 rounded-2xl border border-border/60 bg-card p-3">
      <div className="flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent-surface">
          <CalendarIcon className="size-4 text-muted-foreground" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <div
            className={cn(
              "font-reading text-sm font-medium text-foreground",
              invite.cancelled && "line-through",
            )}
          >
            {invite.summary}
          </div>
          {when ? <div className="text-body text-muted-foreground">{when}</div> : null}
          {was ? (
            <div className="text-body text-muted-foreground">
              Moved from <span className="line-through">{was}</span>
            </div>
          ) : null}
          {invite.location ? (
            <div className="flex min-w-0 items-center gap-1 text-body text-muted-foreground">
              <MapPinIcon className="size-3 shrink-0" aria-hidden />
              <span className="min-w-0 truncate">{invite.location}</span>
            </div>
          ) : null}
          {invite.organizer ? (
            <div className="text-body text-muted-foreground">
              Organizer: {invite.organizer.name || invite.organizer.email}
            </div>
          ) : null}
        </div>
        {invite.htmlLink ? (
          <HintTooltip label="Open in calendar">
            <IconButton
              label="Open in calendar"
              onClick={(e) => openLink(invite.htmlLink!, { flip: isModClick(e) })}
            >
              <ExternalLinkIcon className="size-4" />
            </IconButton>
          </HintTooltip>
        ) : null}
      </div>
      {invite.cancelled ? (
        <div className="pl-13 text-sm text-muted-foreground">This event was cancelled.</div>
      ) : invite.inCalendar ? (
        <div className="flex flex-wrap items-center gap-2 pl-13">
          <span className="text-sm text-muted-foreground">
            {answered ? DONE[answered] : "Going?"}
          </span>
          <div className="inline-flex overflow-hidden rounded-pill border border-border/60">
            {CHOICES.map((choice, i) => {
              const active = invite.response === choice.value;
              return (
                <button
                  key={choice.value}
                  type="button"
                  disabled={respond.isPending}
                  aria-pressed={active}
                  onClick={() => !active && respond.mutate(choice.value)}
                  className={cn(
                    "inline-flex h-7 cursor-pointer items-center gap-1 px-3 text-body outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring disabled:opacity-60",
                    i > 0 && "border-l border-border/60",
                    active
                      ? "bg-primary text-primary-foreground"
                      : "text-foreground hover:bg-accent-surface",
                  )}
                >
                  {active ? <CheckIcon className="size-3" /> : null}
                  {choice.label}
                </button>
              );
            })}
          </div>
        </div>
      ) : invite.added ? (
        <div className="flex items-center gap-1.5 pl-13 text-sm text-muted-foreground">
          <CheckIcon className="size-3.5" aria-hidden />
          In your calendar
        </div>
      ) : calendar && !invite.calendarAccess ? (
        <div className="pl-13 text-xs text-muted-foreground">
          Re-add this account to answer from here.
        </div>
      ) : target && invite.start ? (
        <div className="pl-13">
          <Button
            size="sm"
            className="rounded-pill"
            disabled={add.isPending}
            onClick={() => add.mutate()}
          >
            <CalendarPlusIcon aria-hidden />
            Add to calendar
          </Button>
        </div>
      ) : null}
    </div>
  );
}
