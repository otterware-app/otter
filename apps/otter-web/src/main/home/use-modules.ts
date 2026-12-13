import { listen } from "@otter/client/bridge";
import { useLatest } from "@otter/client/use-latest";
import { countSpace } from "@otter/client/usage";
import { workspaceOf } from "../extensions/workspaces";
import { BROWSER_SPACE, CALENDAR_SPACE, workspaceSpace } from "@otter/client/places";
import { useEnabledAppModules } from "../modules/registry";
import type { WorkspaceLocation } from "../extensions/types";
import { useEffect, useRef } from "react";
import { loadModeOrder, orderModes } from "../mail/app-sidebar";
import { CALENDAR_MODES } from "../calendar/dates";
import { useCalendar } from "../calendar/calendar-store";
import { useCommandHandlers } from "../keybindings/dispatch";
import { MODE_JUMP_COMMANDS } from "../keybindings/commands";
import { modeOf, type AppMode, firstLabelOf } from "../mail/spaces";
import { useBrowser } from "@otter/browser/ui/store";
import { type MailLoc } from "./location";
import type { HomeRoutes } from "./use-routes";

export function useReturnToMail({ space, mailLoc, go }: HomeRoutes, firstAccount: string | null) {
  const previous = useRef<MailLoc | null>(null);
  useEffect(() => {
    if (mailLoc && modeOf(space?.id ?? null) === "mail") previous.current = mailLoc;
  }, [mailLoc, space]);
  return () => {
    const back = previous.current;
    if (back) go({ ...back, messageId: null });
    else if (firstAccount)
      go({ mailbox: firstAccount, label: firstLabelOf(firstAccount), messageId: null });
  };
}

export function useHomeModules(
  routes: HomeRoutes,
  closePeek: () => void,
  leaveWorkspace: () => void,
  showChats: () => void,
) {
  const {
    mailLoc,
    initialized,
    go,
    leaveSettings,
    space,
    compose: { composeOpen },
    settings: { settingsRoute },
  } = routes;
  const selectedLabelId = mailLoc?.label ?? "INBOX";
  const workspaceItem = space?.kind === "workspace" ? (mailLoc?.messageId ?? null) : null;
  const isChats = space?.kind === "chats";
  const isCalendar = space?.kind === "calendar";
  const workspace = space?.kind === "workspace" ? workspaceOf(space.id) : undefined;
  const isBrowserModule = space?.kind === "browser";
  const enabledModules = useEnabledAppModules();
  const browserModuleOn = enabledModules.some((m) => m.id === "browser");
  const ownsMain = isChats || isCalendar || isBrowserModule || workspace !== undefined;
  const spaceUsed = settingsRoute
    ? "settings"
    : isChats
      ? "agents"
      : isCalendar
        ? "calendar"
        : isBrowserModule
          ? "browser"
          : (workspace?.id ?? "mail");
  useEffect(() => countSpace(spaceUsed), [spaceUsed]);
  const openBrowserModule = () => {
    const { activeId } = useBrowser.getState();
    go({
      mailbox: BROWSER_SPACE,
      label: activeId ? "tab" : firstLabelOf(BROWSER_SPACE),
      messageId: activeId,
      account: null,
      focusId: null,
    });
  };
  const lastCalendarMode = useRef<string>("week");
  const lastInWorkspace = useRef(new Map<string, WorkspaceLocation>());
  useEffect(() => {
    if (isCalendar && CALENDAR_MODES.some((m) => m.mode === selectedLabelId))
      lastCalendarMode.current = selectedLabelId;
    if (workspace)
      lastInWorkspace.current.set(workspace.id, {
        location: selectedLabelId,
        item: workspaceItem,
      });
  });
  const goInWorkspace = (to: Partial<WorkspaceLocation>, replace = false) =>
    go(
      {
        label: to.location ?? selectedLabelId,
        messageId: to.item ?? null,
        account: null,
        focusId: null,
      },
      replace,
    );
  const mode: AppMode = composeOpen ? "mail" : modeOf(space?.id ?? null);
  const switchMode = (next: AppMode) => {
    closePeek();
    if (next === mode && !settingsRoute) return;
    if (next === "mail") {
      if (composeOpen || (settingsRoute && mode === "mail")) leaveSettings();
      else leaveWorkspace();
    } else if (next === "calendar") {
      go({
        mailbox: CALENDAR_SPACE,
        label: lastCalendarMode.current,
        messageId: null,
        account: null,
        focusId: null,
      });
    } else if (next === "browser") {
      openBrowserModule();
    } else if (next.startsWith("workspace:")) {
      const id = next.slice("workspace:".length);
      const last = lastInWorkspace.current.get(id);
      go({
        mailbox: workspaceSpace(id),
        label: last?.location ?? firstLabelOf(workspaceSpace(id)),
        messageId: last?.item ?? null,
        account: null,
        focusId: null,
      });
    } else {
      showChats();
    }
  };
  const jumpToMode = (index: number) => {
    const target = orderModes(enabledModules, loadModeOrder())[index];
    if (!target) return false;
    switchMode(target.mode);
  };

  useCommandHandlers(
    Object.fromEntries(MODE_JUMP_COMMANDS.map((command, i) => [command, () => jumpToMode(i)])),
  );
  // The module shown, turned off (in Settings, on another device): the rail's first one opens.
  const shownModuleOff =
    initialized &&
    !settingsRoute &&
    !composeOpen &&
    enabledModules.length > 0 &&
    !enabledModules.some((m) => m.mode === mode);
  const leaveModuleOff = useLatest(() => {
    const first = orderModes(enabledModules, loadModeOrder())[0];
    if (first) switchMode(first.mode);
  });
  useEffect(() => {
    if (shownModuleOff) leaveModuleOff.current();
  }, [shownModuleOff, leaveModuleOff]);
  const showEvent = useLatest(
    (event: { accountId: string; calendarId: string; id: string; startMs: number }) => {
      if (!isCalendar || composeOpen || settingsRoute) switchMode("calendar");
      useCalendar.getState().show(event);
    },
  );
  useEffect(
    () =>
      listen("calendar:openEvent", (event) => {
        if (event?.id && event.accountId && event.calendarId) showEvent.current(event);
      }),
    [showEvent],
  );

  return {
    mode,
    switchMode,
    goInWorkspace,
    openBrowserModule,
    browserModuleOn,
    ownsMain,
    workspace,
    isCalendar,
    isChats,
    isBrowserModule,
    workspaceItem,
  };
}

export type HomeModules = ReturnType<typeof useHomeModules>;
