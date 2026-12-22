import type { UnreadStyle } from "../client/unread-style.ts";

type UnreadLook = {
  marker: "dot" | "bar" | null;
  sender: string;
  subject: string;
  time: string;
  readSender: string;
  readSubject: string;
  shadeRead?: true;
};

export const UNREAD_LOOKS: Record<UnreadStyle, UnreadLook> = {
  dot: {
    marker: "dot",
    sender: "font-semibold text-foreground",
    subject: "font-semibold text-foreground",
    time: "font-medium text-primary",
    readSender: "text-muted-foreground",
    readSubject: "text-foreground/70",
  },
  bar: {
    marker: "bar",
    sender: "font-semibold text-foreground",
    subject: "font-semibold text-foreground",
    time: "font-medium text-foreground",
    readSender: "text-muted-foreground",
    readSubject: "text-foreground/70",
  },
  color: {
    marker: "dot",
    sender: "font-semibold text-foreground",
    subject: "font-semibold text-primary",
    time: "font-semibold text-primary",
    readSender: "text-foreground",
    readSubject: "text-foreground",
  },
  shade: {
    marker: null,
    sender: "font-bold text-foreground",
    subject: "font-bold text-foreground",
    time: "font-bold text-foreground",
    readSender: "text-foreground",
    readSubject: "text-foreground",
    shadeRead: true,
  },
};

export type RowState = { look: UnreadLook; unread: boolean; selected: boolean };

export const isReadShaded = ({ look, unread }: RowState) => !unread && !!look.shadeRead;

const UNREAD_BAR =
  "before:absolute before:inset-y-(--workspace-gap) before:left-1.5 before:w-[3px] before:rounded-full before:bg-primary";

export const unreadBar = ({ look, unread }: RowState) =>
  unread && look.marker === "bar" ? UNREAD_BAR : "";

export const showsUnreadDot = ({ look, unread, selected }: RowState) =>
  unread && !selected && look.marker === "dot";

export const timeColor = ({ look, unread }: RowState) =>
  unread ? look.time : "text-muted-foreground";
