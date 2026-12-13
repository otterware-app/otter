import { listen } from "@otter/client/bridge";
import { useLatest } from "@otter/client/use-latest";
import { countSpace } from "@otter/client/usage";
import { EXTENSIONS } from "../extensions/registry";
import { openModule } from "../modules/navigation";
import type { AppModule } from "../modules/types";
import { useEnabledAppModules } from "../modules/registry";
import type { WorkspaceLocation } from "../extensions/types";
import { useEffect, useRef } from "react";
import { useRailModules } from "../modules/rail";
import { useCalendar } from "@otter/extension-calendar/ui/calendar-store";
import { useCommandHandlers } from "../keybindings/dispatch";
import { MODE_JUMP_COMMANDS } from "../keybindings/commands";
import { modeOf, type AppMode, firstLabelOf } from "../shell/spaces";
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
  const isChats = space?.kind === "chats";
  const isCalendar = space?.kind === "calendar";
  const isBrowserModule = space?.kind === "browser";
  const enabledModules = useEnabledAppModules();
  const visibleModules = useRailModules();
  const mode: AppMode = composeOpen ? "mail" : modeOf(space?.id ?? null);
  const active = enabledModules.find((entry) => entry.mode === mode);
  const workspace = active?.workspace;
  const browserModuleOn = enabledModules.some((m) => m.id === "browser");
  const ownsMain = !!(active?.shell?.Main || workspace);
  // Only bundled identifiers belong in usage counts. Installed package names can be private.
  const spaceUsed = settingsRoute
    ? "settings"
    : !active
      ? "mail"
      : EXTENSIONS.some((entry) => entry.manifest === active.owner)
        ? active.id
        : "extension";
  useEffect(() => countSpace(spaceUsed), [spaceUsed]);
  const previous = useRef(
    new Map<string, { owner: AppModule["owner"]; place: WorkspaceLocation }>(),
  );
  useEffect(() => {
    for (const [id, { owner }] of previous.current) {
      if (!enabledModules.some((entry) => entry.id === id && entry.owner === owner))
        previous.current.delete(id);
    }
    if (!active?.space || active.shell?.open || mailLoc?.mailbox !== active.space) return;
    previous.current.set(active.id, {
      owner: active.owner,
      place: { location: mailLoc.label, item: active.workspace ? mailLoc.messageId : null },
    });
  }, [enabledModules, active, mailLoc]);
  const activeRef = useLatest(active);
  const goInWorkspace = (to: Partial<WorkspaceLocation>, replace = false) => {
    if (!active || active.owner !== activeRef.current?.owner || active.id !== activeRef.current.id)
      return;
    go(
      {
        label: to.location ?? selectedLabelId,
        messageId: to.item ?? null,
        account: null,
        focusId: null,
      },
      replace,
    );
  };
  const switchMode = (next: AppMode) => {
    closePeek();
    if (next === mode && !settingsRoute) return;
    const target = enabledModules.find((entry) => entry.mode === next);
    if (!target) return;
    openModule(target, previous.current.get(target.id)?.place, {
      resumeMail: () => {
        if (composeOpen || (settingsRoute && mode === "mail")) leaveSettings();
        else leaveWorkspace();
      },
      resumeChats: showChats,
      openSpace: (mailbox, label, messageId) =>
        go({ mailbox, label, messageId, account: null, focusId: null }),
    });
  };
  const jumpToMode = (index: number) => {
    const target = visibleModules[index];
    if (!target) return false;
    switchMode(target.mode);
  };

  useCommandHandlers(
    Object.fromEntries(MODE_JUMP_COMMANDS.map((command, i) => [command, () => jumpToMode(i)])),
  );
  // The module shown, turned off (in Settings, on another device): the rail's first one opens.
  const shownModuleOff =
    initialized && !settingsRoute && !composeOpen && visibleModules.length > 0 && !active;
  const leaveModuleOff = useLatest(() => {
    const first = visibleModules[0];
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
    active,
    mode,
    switchMode,
    goInWorkspace,
    openBrowserModule: () => switchMode("browser"),
    browserModuleOn,
    ownsMain,
    workspace,
    isCalendar,
    isChats,
    isBrowserModule,
  };
}

export type HomeModules = ReturnType<typeof useHomeModules>;
