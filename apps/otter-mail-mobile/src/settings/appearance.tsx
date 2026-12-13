import {
  UNREAD_STYLE_KEY,
  UNREAD_STYLES,
  unreadStyle,
} from "@otter/extension-mail/client/unread-style";
import { setSyncedPreference } from "@otter/client/preferences";
import { PickerRow } from "@otter/ui-native/components/picker-row";
import { SettingsSwitchRow } from "@otter/ui-native/components/settings";

import { setFullWidthMessages, useFullWidthMessages, usePreference } from "./preferences.ts";

const unreadStyles = (Object.keys(UNREAD_STYLES) as (keyof typeof UNREAD_STYLES)[]).map(
  (value) => ({ value, label: UNREAD_STYLES[value].label }),
);

/** How mail looks, in Settings' Appearance as on the Mac: rows, not a section, so they share its card. */
export function useMailAppearanceRows() {
  const grouped = usePreference("otter:group-messages-by-day") !== "false";
  const fullRows = usePreference("otter:full-width-rows") === "true";
  const unread = unreadStyle(usePreference(UNREAD_STYLE_KEY));
  const fullMessages = useFullWidthMessages();
  return [
    <SettingsSwitchRow
      key="full-messages"
      icon="arrow.left.and.right"
      title="Full-width messages"
      value={fullMessages}
      onValueChange={setFullWidthMessages}
    />,
    <SettingsSwitchRow
      key="full-rows"
      icon="rectangle.grid.1x2"
      title="Full-width list"
      value={fullRows}
      onValueChange={(value) => setSyncedPreference("otter:full-width-rows", String(value))}
    />,
    <SettingsSwitchRow
      key="grouped"
      icon="calendar"
      title="Group messages by day"
      value={grouped}
      onValueChange={(value) => setSyncedPreference("otter:group-messages-by-day", String(value))}
    />,
    <PickerRow
      key="unread"
      icon="envelope.badge"
      title="Unread mail"
      value={unread}
      options={unreadStyles}
      onChange={(style) => setSyncedPreference(UNREAD_STYLE_KEY, style)}
    />,
  ];
}
