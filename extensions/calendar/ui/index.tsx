import { lazy } from "react";
import { CALENDAR_SPACE } from "@otter/client/places";
import type {
  UiExtension,
  ShellMainProps,
  ShellSidebarProps,
} from "@otter/otter-web/extension-kit";
import { OtterCalendarIcon } from "@otter/otter-web/extension-kit/shell/app-icons";
import { manifest } from "../manifest";
import { CalendarSidebar } from "./calendar-sidebar";
import { CalendarView } from "./calendar-view";
import { CALENDAR_MODES, type CalendarMode } from "./dates";
import invites from "./invites";

export default {
  mailFeatures: [invites],
  manifest,
  modules: [
    {
      id: "calendar",
      mode: "calendar",
      Appearance: lazy(() =>
        import("./settings/pane").then((m) => ({ default: m.CalendarLookSection })),
      ),
      Settings: lazy(() => import("./settings/pane").then((m) => ({ default: m.CalendarPane }))),
      space: { kind: "calendar", id: CALENDAR_SPACE },
      acceptsLocation: (location) => CALENDAR_MODES.some(({ mode }) => mode === location),
      Icon: OtterCalendarIcon,
      Sidebar: ({ location }: ShellSidebarProps) => (
        <CalendarSidebar mode={location as CalendarMode} />
      ),
      Main: ({ location, go, titleLeading, titleTrailing }: ShellMainProps) => (
        <CalendarView
          mode={location as CalendarMode}
          onMode={(mode) => go({ location: mode }, true)}
          titleLeading={titleLeading}
          titleTrailing={titleTrailing}
        />
      ),
    },
  ],
} satisfies UiExtension;
