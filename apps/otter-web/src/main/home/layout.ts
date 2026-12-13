import type { MailLayout } from "../theme/interface-settings";
const READER_MIN_WIDTH = 360;
// Auto layout: below this, the reader beside the list is too narrow to read in.
const AUTO_SPLIT_READER_WIDTH = 560;
const FRAME_INSET = 4;
/** `--workspace-rail-width`. */
const RAIL_WIDTH = 52;
export const paneLimits = {
  sidebar: { initial: 240, min: 180, max: 400 },
  list: { initial: 380, min: 280, max: 640 },
  calendar: { initial: 260, min: 220, max: 480 },
  browser: { initial: 340, min: 280, max: 2400 },
};

export type Pane = keyof typeof paneLimits;
type Widths = Partial<Record<Pane, number>>;

function remaining(width: number, { sidebar = 0, list = 0, calendar = 0, browser = 0 }: Widths) {
  return width - RAIL_WIDTH - FRAME_INSET - sidebar - list - calendar - browser;
}

export function panelRoom(width: number, occupied: Widths) {
  return remaining(width, occupied) - READER_MIN_WIDTH;
}

export function mailLayoutFor(setting: MailLayout, width: number, occupied: Widths) {
  if (setting !== "auto") return setting;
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
