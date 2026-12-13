import { ipc } from "@otter/client/bridge";
import { track } from "@otter/client/usage";
import type { EventInput, RespondOptions, RsvpResponse } from "@otter/contracts/calendar";
import { toast } from "@otter/ui/components/toast";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { eventsKey, type CachedRange } from "./api";
import { sameEvent, withTimes, type CalEvent, type CalendarRef } from "./events";

export type CalendarActions = ReturnType<typeof calendarActions>;

export function useCalendarActions() {
  return calendarActions(useQueryClient());
}

function where(event: CalEvent) {
  return { accountId: event.accountId, calendarId: event.calendarId, eventId: event.id };
}

type Edit = Pick<
  EventInput,
  "title" | "location" | "description" | "start" | "end" | "allDay" | "videoCall" | "reminders"
>;

export function calendarActions(qc: QueryClient) {
  function preview(
    event: CalEvent,
    change: (current: CalEvent) => CalEvent | null,
    series = false,
  ) {
    const matches = (entry: CalEvent) =>
      series && event.seriesId
        ? entry.accountId === event.accountId &&
          entry.calendarId === event.calendarId &&
          entry.seriesId === event.seriesId
        : sameEvent(entry, event);
    for (const [key, data] of qc.getQueriesData<CachedRange>({ queryKey: eventsKey })) {
      if (!data?.events.some(matches)) continue;
      const events = data.events.flatMap((entry) =>
        matches(entry) ? (change(entry) ?? []) : entry,
      );
      void qc.cancelQueries({ queryKey: key, exact: true });
      qc.setQueryData<CachedRange>(key, { ...data, events });
    }
  }

  // Core captures the mailbox and serializes writes per event. Always reread its local copy:
  // applying a provider reply here could overwrite a later edit or a replacement account.
  const refresh = () => void qc.invalidateQueries({ queryKey: eventsKey });
  const fail = (what: string) => (err: unknown) => {
    toast.error(what, { description: err instanceof Error ? err.message : String(err) });
    refresh();
  };

  return {
    async create(ref: CalendarRef, input: EventInput, notify: boolean): Promise<CalEvent | null> {
      const { accountId, calendarId } = ref;
      try {
        const made = await ipc("calendar:createEvent", { accountId, calendarId, input, notify });
        track("event_created");
        refresh();
        return withTimes(accountId, calendarId, made);
      } catch (err) {
        fail("Couldn't create the event")(err);
        return null;
      }
    },
    update(event: CalEvent, patch: Edit, notify: boolean): void {
      if (event.readOnly) return;
      const { videoCall, ...fields } = patch;
      preview(event, (current) =>
        withTimes(current.accountId, current.calendarId, {
          ...current,
          ...fields,
          ...(videoCall === false ? { meetingLink: null } : {}),
        }),
      );
      ipc("calendar:updateEvent", { ...where(event), patch, notify }).then(
        refresh,
        fail("Couldn't change the event"),
      );
    },
    remove(event: CalEvent, notify: boolean): void {
      if (event.readOnly) return;
      preview(event, () => null);
      ipc("calendar:deleteEvent", { ...where(event), notify }).then(
        refresh,
        fail("Couldn't delete the event"),
      );
    },
    respond(
      event: CalEvent,
      response: RsvpResponse,
      { allEvents = false, comment = "" }: RespondOptions = {},
    ): void {
      if (event.readOnly) return;
      preview(event, (current) => ({ ...current, response }), allEvents);
      ipc("calendar:respondToEvent", { ...where(event), response, allEvents, comment }).then(
        refresh,
        fail("Couldn't answer the invitation"),
      );
    },
  };
}
