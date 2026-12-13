import type { ReplyLayout } from "../../client/chat-runs.ts";
import type { Conversation } from "../../client/chat-store.ts";
import { turnDay } from "../../client/chat-time.ts";
import { transcriptRows, type TranscriptRow } from "../../client/transcript.ts";

export type TranscriptItemData = {
  row: TranscriptRow;
  day: string | null;
  gap: number;
  joinsAbove: boolean;
  joinsBelow: boolean;
  answered: number;
  continued: boolean;
};

export const itemKey = (item: TranscriptItemData) => item.row.turn.id;
export const itemType = (item: TranscriptItemData) => item.row.kind;

export function transcriptItems(
  turns: Conversation["turns"],
  layouts: Map<string, ReplyLayout>,
  options: Parameters<typeof transcriptRows>[2],
  now = Date.now(),
): TranscriptItemData[] {
  const rows = transcriptRows(turns, layouts, options);
  let previous: { startedAt?: number } = {};

  const days = turns.map((turn) => {
    const day = turnDay([previous, turn], 1, now);
    if (turn.startedAt !== undefined) previous = turn;
    return day;
  });
  const items: TranscriptItemData[] = [];
  let answered = 0;
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index];
    const turn = row.turn;
    const next = turns[index + 1];
    items[index] = {
      row,
      day: days[index],
      gap: next?.role === turn.role ? 4 : 12,
      joinsAbove: index > 0 && turns[index - 1].role === "user",
      joinsBelow: next?.role === "user",
      answered: turn.role === "user" ? answered : 0,
      continued:
        index > 0 &&
        (turns[index - 1].intent === "steer" || turns[index - 1].intent === "promoted"),
    };
    if (turn.role === "assistant") answered = turn.finishedAt ? 2 : 1;
  }
  return items;
}
