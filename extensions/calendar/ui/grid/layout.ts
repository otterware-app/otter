import { MINUTE, addDays, minutesOfDay } from "../dates";
import type { CalEvent } from "../events";

export const HOUR_PX = 48;

export function blockPosition(dayStart: number, startMs: number, endMs: number, minimum: number) {
  const end = addDays(new Date(dayStart), 1).getTime();
  const top = startMs <= dayStart ? 0 : minutesOfDay(new Date(startMs));
  const bottom = endMs >= end ? 24 * 60 : minutesOfDay(new Date(endMs));
  return { top: (top * HOUR_PX) / 60, height: Math.max(((bottom - top) * HOUR_PX) / 60, minimum) };
}

/**
 * Where they overlap, Notion Calendar's way: each cluster's events take a column,
 * a later one laid over the one before, so each keeps more than its share.
 */
export function layoutDay(events: CalEvent[]): Map<CalEvent, { col: number; cols: number }> {
  const sorted = [...events].sort((a, b) => a.startMs - b.startMs || b.endMs - a.endMs);
  const placed = new Map<CalEvent, { col: number; cols: number }>();
  let cluster: CalEvent[] = [];
  let columns: number[] = [];
  let clusterEnd = -Infinity;
  const close = () => {
    for (const e of cluster) placed.get(e)!.cols = columns.length;
    cluster = [];
    columns = [];
  };
  for (const e of sorted) {
    const end = Math.max(e.endMs, e.startMs + 20 * MINUTE);
    if (e.startMs >= clusterEnd) close();
    let col = columns.findIndex((until) => until <= e.startMs);
    if (col < 0) col = columns.push(end) - 1;
    else columns[col] = end;
    placed.set(e, { col, cols: 0 });
    cluster.push(e);
    clusterEnd = Math.max(clusterEnd, end);
  }
  close();
  return placed;
}

export function allDayLanes(days: Date[], events: CalEvent[]) {
  const first = days[0].getTime();
  const last = addDays(days[days.length - 1], 1).getTime();
  const lanes: number[] = [];
  const bars = events
    .filter((e) => e.endMs > first && e.startMs < last)
    .sort((a, b) => a.startMs - b.startMs || b.endMs - a.endMs)
    .flatMap((event) => {
      // The columns it covers (by date: a day across a clock change is 23 or
      // 25 hours long, and hidden weekends lie between columns).
      const from = days.findIndex((d) => addDays(d, 1).getTime() > event.startMs);
      const to = days.filter((d) => d.getTime() < event.endMs).length;
      if (from < 0 || to <= from) return [];
      let lane = lanes.findIndex((until) => until <= from);
      if (lane < 0) lane = lanes.push(to) - 1;
      else lanes[lane] = to;
      return [{ event, from, to, lane }];
    });

  return { bars, count: lanes.length };
}
