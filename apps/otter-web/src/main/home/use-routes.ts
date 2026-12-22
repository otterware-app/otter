import { listen } from "@otter/client/bridge";
import { useHandlers, useLatest } from "@otter/client/use-latest";
import { track } from "@otter/client/usage";
import { useLayoutEffect, useEffect, useMemo, useRef, useState } from "react";
import { useMatch, useNavigate, useRouter } from "@tanstack/react-router";
import { isSpaceId } from "@otter/client/places";
import { moduleOfSpace } from "../extensions/workspaces";
import { SEARCH_MAILBOX } from "@otter/extension-mail/client/gmail-query";
import type { SettingsRoute } from "../settings/settings-page";
import { isTypingTarget } from "../keybindings/targets";
import { installedPreferences } from "../modules/installed-preferences";
import { loadLastLocation, saveLastLocation } from "./last-location";
import { useMailboxSelection } from "@otter/extension-mail/client/selection";
import { CUSTOM_MAILBOX_FOLDERS } from "@otter/extension-mail/client/custom-mailboxes";
import type { useMailboxes } from "../mailboxes";
import { firstLabelOf, modeOf, spaceOf, type Space } from "../shell/spaces";
import { takeNewWindowClick, watchNewWindowClicks } from "../new-window-click";
import { appApi, type MailtoTarget, type SettingsPane } from "../app-api";
import { locationHref, nextLocation, sameLoc, type MailLoc } from "./location";

type Mailboxes = ReturnType<typeof useMailboxes>;

function useRouteMailLoc(): MailLoc | null {
  const mailboxMessage = useMatch({
    from: "/mail/mail/$mailbox/$label/$messageId",
    shouldThrow: false,
  });
  const spaceItem = useMatch({ from: "/mail/$space/$label/$messageId", shouldThrow: false });
  const mailboxList = useMatch({ from: "/mail/mail/$mailbox/$label", shouldThrow: false });
  const spaceList = useMatch({ from: "/mail/$space/$label", shouldThrow: false });
  const message = mailboxMessage ?? spaceItem;
  const list = mailboxList ?? spaceList;
  if (message) {
    const { mailbox, label, messageId } = message.params;
    const { account, message: focusId } = message.search;
    return { mailbox, label, messageId, account: account ?? null, focusId: focusId ?? null };
  }
  if (list) {
    const { mailbox, label } = list.params;
    return { mailbox, label, messageId: null, account: null, focusId: null };
  }
  return null;
}

function savedLoc(): MailLoc {
  const saved = loadLastLocation(installedPreferences());
  const [mailbox, label] = saved ? [saved.accountId, saved.labelId] : ["", "INBOX"];
  return { mailbox, label, messageId: null, account: null, focusId: null };
}

function placeFor(loc: MailLoc, mailboxes: Mailboxes): MailLoc {
  const { accounts } = mailboxes;
  const module = isSpaceId(loc.mailbox) && moduleOfSpace(loc.mailbox);
  if (module) {
    const { acceptsLocation } = module.workspace ?? module.shell;
    if (acceptsLocation && !acceptsLocation(loc.label))
      return {
        mailbox: loc.mailbox,
        label: module.manifest.home,
        messageId: null,
        account: null,
        focusId: null,
      };
    return loc.account || loc.focusId ? { ...loc, account: null, focusId: null } : loc;
  }
  if (spaceOf(loc.mailbox, mailboxes)) {
    if (!loc.account || accounts.some((account) => account.id === loc.account)) return loc;
    return { ...loc, messageId: null, account: null, focusId: null };
  }
  const mailbox = accounts[0]?.id ?? loc.mailbox;
  return { mailbox, label: firstLabelOf(mailbox), messageId: null, account: null, focusId: null };
}

function useRouteSettings(): SettingsRoute | null {
  const paneMatch = useMatch({ from: "/mail/settings/$pane", shouldThrow: false });
  const itemMatch = useMatch({ from: "/mail/settings/$pane/$item", shouldThrow: false });
  const pane = itemMatch?.params.pane ?? paneMatch?.params.pane;
  const item = itemMatch?.params.item;
  const target = (itemMatch ?? paneMatch)?.search.target;
  return useMemo(() => (pane ? { pane, item, target } : null), [pane, item, target]);
}

export function useWindowRequest<T>(
  channel: "settings:open" | "compose:mailto" | "mail:open",
  take: () => Promise<T | null>,
  apply: (target: T) => void,
  enabled = true,
) {
  const target = useLatest(apply);
  useEffect(() => {
    if (!enabled) return;
    let closed = false;
    let pending = Promise.resolve();
    // Desktop targets are consumed once. Drain in arrival order, including any pending at startup.
    const pull = () => {
      pending = pending.then(async () => {
        if (closed) return;
        const value = await take().catch(() => null);
        if (!closed && value) target.current(value);
      });
    };
    const off = listen(channel, pull);
    pull();
    return () => {
      closed = true;
      off();
    };
  }, [channel, take, target, enabled]);
}

function useWindowHistory() {
  const router = useRouter();
  useEffect(() => {
    const unwatch = watchNewWindowClicks();
    const unblock = router.history.block({
      blockerFn: ({ nextLocation }) => {
        if (!takeNewWindowClick()) return false;
        void appApi.openWindow(nextLocation.href);
        return true;
      },
      enableBeforeUnload: false,
    });
    return () => {
      unwatch();
      unblock();
    };
  }, [router]);

  useEffect(() => {
    const back = listen("nav:back", () => {
      if (router.history.canGoBack()) router.history.back();
    });
    const forward = listen("nav:forward", () => router.history.forward());
    return () => {
      back();
      forward();
    };
  }, [router]);
}

function useSettings(close: () => void) {
  const navigate = useNavigate();
  const settingsRoute = useRouteSettings();
  const lastPaneRef = useRef<SettingsPane>("general");
  useLayoutEffect(() => {
    if (settingsRoute && settingsRoute.pane !== "modules") lastPaneRef.current = settingsRoute.pane;
  });

  const { openSettings, dismissSettings, onKeyDown } = useHandlers({
    openSettings({ pane = lastPaneRef.current, item, target }: Partial<SettingsRoute> = {}) {
      const replace = settingsRoute?.pane === pane && settingsRoute.item === item;
      void (item
        ? navigate({
            to: "/settings/$pane/$item",
            params: { pane, item },
            search: { target },
            replace,
          })
        : navigate({ to: "/settings/$pane", params: { pane }, search: { target }, replace }));
    },
    dismissSettings() {
      if (settingsRoute) close();
    },
    onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || !settingsRoute) return;
      if (event.target instanceof Element && event.target.closest("[data-own-escape]")) return;
      if (isTypingTarget(event)) {
        (document.activeElement as HTMLElement | null)?.blur();
        return;
      }
      event.preventDefault();
      close();
    },
  });
  useWindowRequest("settings:open", appApi.getSettingsTarget, openSettings);
  useEffect(() => {
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onKeyDown]);
  return { settingsRoute, openSettings, dismissSettings };
}

function useCompose(close: () => void) {
  const navigate = useNavigate();
  const composeOpen = useMatch({ from: "/mail/compose", shouldThrow: false }) !== undefined;
  useEffect(() => {
    if (composeOpen) track("compose_opened");
  }, [composeOpen]);
  // What the new message starts with (a mailto: link from the OS, an address
  // from the reader). The seq keys NewMessageView so one arriving while the
  // composer is open re-seeds it.
  const [mailtoPrefill, setMailtoPrefill] = useState<MailtoTarget | null>(null);
  const [mailtoSeq, setMailtoSeq] = useState(0);
  const openCompose = (prefill: MailtoTarget | null = null) => {
    if (composeOpen && !prefill) return;
    setMailtoPrefill(prefill);
    if (prefill) setMailtoSeq((n) => n + 1);
    if (!composeOpen) void navigate({ to: "/compose" });
  };

  useWindowRequest("compose:mailto", appApi.takePendingMailto, openCompose);
  const closeCompose = () => {
    setMailtoPrefill(null);
    close();
  };
  return { composeOpen, openCompose, closeCompose, mailtoPrefill, mailtoSeq };
}

function useUnderlyingPlace() {
  const routeLoc = useRouteMailLoc();
  const [lastMail, setLastMail] = useState<MailLoc | null>(null);
  if (routeLoc && !sameLoc(routeLoc, lastMail)) setLastMail(routeLoc);
  return { routeLoc, placeUnderOverlay: routeLoc ?? lastMail };
}

function accountAt(location: MailLoc | null, space: Space | null, { accounts }: Mailboxes) {
  if (location?.account) return accounts.find((account) => account.id === location.account);
  if (space?.kind === "mailbox" || space?.kind === "alias") return space.account;
  return space?.kind === "custom" ? accounts[0] : undefined;
}

const openMessageKey = (location: MailLoc | null) =>
  location?.messageId
    ? JSON.stringify([location.mailbox, location.account, location.messageId])
    : null;

const selectsMessageInShownList = (next: MailLoc, shown: MailLoc | null) =>
  next.messageId != null &&
  next.mailbox === shown?.mailbox &&
  next.label === shown.label &&
  modeOf(next.mailbox) === "mail";

function withKnownFolder(location: MailLoc | null, space: Space | null) {
  const label = location?.label ?? "INBOX";
  const known =
    space?.kind !== "custom" ||
    label === SEARCH_MAILBOX ||
    (CUSTOM_MAILBOX_FOLDERS as readonly string[]).includes(label);
  return known ? location : nextLocation(location, { label: "INBOX" });
}

function useCorrectedAddress(enabled: boolean, correct: MailLoc | null, shown: MailLoc | null) {
  const navigate = useNavigate();
  const replaceHref = enabled && correct && !sameLoc(correct, shown) ? locationHref(correct) : null;
  useEffect(() => {
    if (replaceHref) void navigate({ href: replaceHref, replace: true });
  }, [navigate, replaceHref]);
}

function useSavedLocation(enabled: boolean, accountId: string | null, labelId: string) {
  useEffect(() => {
    if (!enabled || !accountId) return;
    if (!isSpaceId(accountId) && labelId === SEARCH_MAILBOX) return;
    saveLastLocation({ accountId, labelId }, installedPreferences());
  }, [enabled, accountId, labelId]);
}

export function useHomeRoutes(mailboxes: Mailboxes, ready: boolean) {
  useWindowHistory();
  const navigate = useNavigate();
  const { routeLoc, placeUnderOverlay } = useUnderlyingPlace();
  const location = ready ? placeFor(placeUnderOverlay ?? savedLoc(), mailboxes) : placeUnderOverlay;
  const selectedAccountId = location?.mailbox ?? null;
  const space = selectedAccountId ? spaceOf(selectedAccountId, mailboxes) : null;
  const selection = useMailboxSelection(
    openMessageKey(location),
    accountAt(location, space, mailboxes),
  );
  const mailLoc = selection.changed ? nextLocation(location, { messageId: null }) : location;
  const initialized = ready && !!mailLoc;
  const { go, leaveSettings } = useHandlers({
    go(change: Partial<MailLoc>, replace = false) {
      const next = nextLocation(mailLoc, change);
      if (!next) return;
      const resetScroll = !selectsMessageInShownList(next, routeLoc);
      void navigate({ href: locationHref(next), replace, resetScroll });
    },
    leaveSettings() {
      if (mailLoc) void navigate({ href: locationHref(mailLoc) });
      else void navigate({ to: "/" });
    },
  });

  const settings = useSettings(leaveSettings);
  const compose = useCompose(leaveSettings);
  const overlay = !!settings.settingsRoute || compose.composeOpen;
  const { dismissOverlay } = useHandlers({
    dismissOverlay() {
      if (overlay) leaveSettings();
    },
  });

  useCorrectedAddress(initialized && !overlay, withKnownFolder(mailLoc, space), routeLoc);
  useSavedLocation(initialized, selectedAccountId, mailLoc?.label ?? "INBOX");

  return { mailLoc, initialized, space, go, leaveSettings, settings, compose, dismissOverlay };
}

export type HomeRoutes = ReturnType<typeof useHomeRoutes>;
