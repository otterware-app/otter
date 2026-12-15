import { WORKSPACE_GAP } from "@otter/ui/lib/workspace";
import type { MailLayout } from "../theme/interface-settings";
const READER_MIN_WIDTH = 360;
// Auto layout: below this, the reader beside the list is too narrow to read in.
const AUTO_SPLIT_READER_WIDTH = 560;
export const RAIL_SIZE = 40;
export const paneLimits = {
  sidebar: { initial: 240, min: 180, max: 400 },
  list: { initial: 380, min: 280, max: 640 },
  agent: { initial: 360, min: 320, max: 640 },
  calendar: { initial: 260, min: 220, max: 640 },
  browser: { initial: 340, min: 280, max: 2400 },
};

export type Panel = "agent" | "calendar";
export type Pane = keyof typeof paneLimits;
type Widths = Partial<Record<Pane | "rail", number>>;

function remaining(
  width: number,
  { rail = RAIL_SIZE, sidebar = 0, list = 0, agent = 0, calendar = 0, browser = 0 }: Widths,
) {
  const railWidth = rail ? rail + WORKSPACE_GAP : 0;
  return width - railWidth - WORKSPACE_GAP - sidebar - list - agent - calendar - browser;
}

export function canSplitBrowser(width: number, occupied: Widths) {
  return remaining(width, occupied) >= 2 * 460;
}

export function browserSplitWidth(width: number, occupied: Widths) {
  return Math.min(720, Math.round(remaining(width, occupied) / 2));
}

export function panelRoom(width: number, occupied: Widths) {
  return remaining(width, occupied) - READER_MIN_WIDTH;
}

export function mailLayoutFor(setting: MailLayout, width: number, occupied: Widths) {
  if (setting === "full") return setting;
  if (setting === "split")
    return (occupied.agent || occupied.calendar) && remaining(width, occupied) < READER_MIN_WIDTH
      ? "full"
      : "split";
  return remaining(width, occupied) >= AUTO_SPLIT_READER_WIDTH ? "split" : "full";
}

export function mailPaneLayout({
  fullInbox,
  hasList,
  settings,
  composing,
  reading,
}: {
  fullInbox: boolean;
  hasList: boolean;
  settings: boolean;
  composing: boolean;
  reading: boolean;
}) {
  const listMounted = hasList && !settings;
  const showMain = !fullInbox || !listMounted || reading || composing;
  const listVisible = listMounted && !composing && (!fullInbox || !showMain);
  return { listMounted, listVisible, showMain, joined: listVisible && showMain };
}
