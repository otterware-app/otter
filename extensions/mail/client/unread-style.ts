/** How unread mail stands out in the message list, on every app (the synced `otter:unread-style`). */
export const UNREAD_STYLES = {
  bar: { label: "Bar", description: "A blue bar along the edge of each unread message." },
  dot: { label: "Dot", description: "A blue dot, with the sender and subject in bold." },
  color: { label: "Color", description: "A blue dot, with the subject and time in blue." },
  shade: { label: "Shade read", description: "Unread mail in bold, read mail on gray." },
} as const;
export type UnreadStyle = keyof typeof UNREAD_STYLES;
export const DEFAULT_UNREAD_STYLE: UnreadStyle = "bar";
export const UNREAD_STYLE_KEY = "otter:unread-style";

export function unreadStyle(value: string | null): UnreadStyle {
  return value !== null && Object.hasOwn(UNREAD_STYLES, value)
    ? (value as UnreadStyle)
    : DEFAULT_UNREAD_STYLE;
}
