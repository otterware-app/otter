import type { MessageSummary } from "@otter/extension-mail/client/types";
import { useNavigationContainerRef, useRouter, type Href } from "expo-router";
import { useEffect, useSyncExternalStore } from "react";

import type { NotificationThreadTarget } from "../notifications/notification-tap.ts";
import { MODAL_ROUTES, planInboxNavigation, planThreadNavigation } from "./navigation-plan.ts";

/** What the home shows: a mailbox or custom mailbox by its id, and a folder in it. */
export type Place = { account: string | null; label: string };

let place: Place = { account: null, label: "INBOX" };
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePlace(): Place {
  return useSyncExternalStore(subscribe, () => place);
}

/** Shows another mailbox or folder: the same home, what it lists set again (the Swift app's `select`). */
export function setPlace(account: string, label = "INBOX"): void {
  if (place.account === account && place.label === label) return;
  place = { account, label };
  for (const listener of listeners) listener();
}

type Container = ReturnType<typeof useNavigationContainerRef>;

let container: Container | null = null;

/** The root layout hands over the navigation, for `closeModals` to look through. */
export function useFollowNavigation(): void {
  const ref = useNavigationContainerRef();
  useEffect(() => {
    container = ref;
  }, [ref]);
}

function rootStackState() {
  if (!container?.isReady()) return null;
  let state = container.getRootState();
  while (!state.routeNames.includes("index")) {
    const route = state.routes[state.index];
    if (!route?.state) return null;
    state = route.state as typeof state;
  }
  return state;
}

/**
 * Closes Search, Compose and Settings, so what opens next (a notification's conversation) isn't
 * left behind them. They present over the root stack, which may have stacks of their own in front,
 * so they're popped from the root stack itself.
 */
export function closeModals(): void {
  const state = rootStackState();
  if (!state) return;
  let count = 0;
  for (let i = state.routes.length - 1; i > 0 && MODAL_ROUTES.has(state.routes[i]!.name); i -= 1)
    count += 1;
  if (count > 0) container?.dispatch({ type: "POP", payload: { count }, target: state.key });
}

export function openNotificationThread(
  router: Pick<ReturnType<typeof useRouter>, "navigate" | "replace">,
  target: NotificationThreadTarget,
): void {
  const state = rootStackState();
  const plan = planThreadNavigation(state?.routes);
  if (state && plan.popCount > 0) {
    container?.dispatch({ type: "POP", payload: { count: plan.popCount }, target: state.key });
  }
  const params: Record<string, string> = {
    account: target.account,
    label: target.label,
    source: target.source,
    tap: target.tap,
  };
  if (target.thread) params.thread = target.thread;
  if (target.message) params.message = target.message;
  if (target.fullThread) params.full = "1";
  if (target.error) params.error = target.error;
  if (target.errorMessage) params.errorMessage = target.errorMessage;
  const href = { pathname: "/thread" as const, params };
  if (plan.method === "replace") router.replace(href);
  else router.navigate(href);
}

export function openNotificationInbox(): void {
  const state = rootStackState();
  const { popCount } = planInboxNavigation(state?.routes);
  if (state && popCount > 0) {
    container?.dispatch({ type: "POP", payload: { count: popCount }, target: state.key });
  }
}

/** A draft on its own (or any in Drafts) opens to go on writing; anything else, its conversation. */
export const opensInCompose = (label: string, message: MessageSummary) =>
  message.labelIds.includes("DRAFT") && (label === "DRAFT" || (message.threadCount ?? 1) <= 1);

/** Where a conversation is read: over the mail, or in Search's own stack. */
export type ThreadRoute = "/thread" | "/search/thread";

export function mailHref(
  account: string,
  label: string,
  message: MessageSummary,
  route: ThreadRoute = "/thread",
): Href {
  return opensInCompose(label, message)
    ? { pathname: "/compose", params: { account, draft: message.id, thread: message.threadId } }
    : { pathname: route, params: { account, label, thread: message.threadId } };
}
