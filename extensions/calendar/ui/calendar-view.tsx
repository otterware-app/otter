import { useSyncWhileShown } from "./api";
import { useCalendarActions } from "./actions";
import { useRef, type ReactNode } from "react";
import { useCalendar } from "./calendar-store";
import { useCalendarPreferences } from "./preferences";
import { weekStart, type CalendarMode, calendarRange } from "./dates";
import { AgendaDrawer } from "./agenda";
import { EventPanel } from "./event-panel";
import { TeamPicker } from "./team-picker";
import { addToTeam } from "./teams";
import { MonthGrid } from "./month-grid";
import { TimeGrid } from "./time-grid";
import { CalendarToolbar } from "./calendar-toolbar";
import { useCalendarNavigation, useCalendarCommands } from "./use-calendar-navigation";
import { useCalendarSchedule } from "./use-calendar-schedule";

/** Every account's calendars, its mail on or not. */
export function CalendarView({
  mode,
  titleLeading,
  titleTrailing,
  onMode,
}: {
  mode: CalendarMode;
  titleLeading?: ReactNode;
  titleTrailing?: ReactNode;
  onMode: (mode: CalendarMode) => void;
}) {
  const date = useCalendar((s) => s.date);
  const select = useCalendar((s) => s.select);
  const actions = useCalendarActions();
  const bodyRef = useRef<HTMLDivElement>(null);
  useSyncWhileShown();

  const free = useCalendar((s) => s.free);

  const { weekStart: first, showWeekends, showWeekNumbers, teams } = useCalendarPreferences();
  const range = calendarRange(mode, date, free, showWeekends, weekStart(first));
  const { days, weekends, firstWeekday, strip, buffer, from } = range;
  const {
    events,
    failed,
    needsAccess,
    agendaCalendar,
    colorOf,
    selected,
    draft,
    defaultCalendar,
    listed,
  } = useCalendarSchedule(range);
  const { go, openDay, openWeek, stepGrid, settle, peek } = useCalendarNavigation(range, onMode);
  useCalendarCommands(go, selected, actions);
  const picking = useCalendar((s) => s.picking);
  const setPicking = useCalendar((s) => s.setPicking);

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      {/* Beside the sidebar, as in Notion Calendar. */}
      {agendaCalendar ? (
        <AgendaDrawer
          key={agendaCalendar.key}
          calendar={agendaCalendar}
          color={colorOf(agendaCalendar.key)}
          titleLeading={titleLeading}
        />
      ) : null}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-calendar="">
        <CalendarToolbar
          range={range}
          titleLeading={agendaCalendar ? null : titleLeading}
          titleTrailing={titleTrailing}
          failed={failed}
          needsAccess={needsAccess}
          onMode={onMode}
          go={go}
        />

        <div
          ref={bodyRef}
          className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-(--workspace-pane-radius)"
          onPointerDown={(e) => {
            if (!(e.target as HTMLElement).closest("[data-event]")) select(null);
          }}
        >
          <div
            key={mode === "month" ? `${mode}:${from}` : mode}
            className="flex min-h-0 flex-1 flex-col animate-calendar-in motion-reduce:animate-none"
          >
            {mode === "month" ? (
              <MonthGrid
                days={days}
                columns={weekends ? 7 : 5}
                month={date.getMonth()}
                firstWeekday={firstWeekday}
                showWeekNumbers={showWeekNumbers}
                events={events}
                draft={draft}
                colorOf={colorOf}
                defaultCalendar={defaultCalendar}
                onOpenDay={openDay}
                onOpenWeek={openWeek}
              />
            ) : (
              <TimeGrid
                days={strip}
                visible={days.length}
                buffer={buffer}
                stepRef={stepGrid}
                onSettle={settle}
                onPeek={peek}
                events={events}
                draft={draft}
                colorOf={colorOf}
                defaultCalendar={defaultCalendar}
                actions={actions}
                onOpenDay={openDay}
              />
            )}
          </div>
          {selected || draft ? (
            <EventPanel
              containerRef={bodyRef}
              event={selected}
              draft={draft}
              calendars={listed}
              colorOf={colorOf}
              actions={actions}
            />
          ) : null}
          {picking ? (
            <TeamPicker
              team={picking.teamId ? teams.find((t) => t.id === picking.teamId)?.name : undefined}
              onPick={(teammate) =>
                picking.teamId
                  ? addToTeam(picking.teamId, teammate)
                  : useCalendar.getState().addTeammate(teammate)
              }
              onClose={() => setPicking(null)}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}
