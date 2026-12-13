import { useAgentProviders } from "@otter/extension-agents/client/agent-providers";
import { newChat } from "@otter/extension-agents/client/chat-store";
import { haptics } from "@otter/ui-native/haptics";
import { router, useNavigationContainerRef } from "expo-router";
import { useEffect } from "react";

type Container = ReturnType<typeof useNavigationContainerRef>;
type State = ReturnType<Container["getRootState"]>;

let container: Container | null = null;
/** Settings is the root stack's modal; the rest are the tab stacks' (`presents`). */
const presented = new Set<string>(["settings"]);
const CHAT = "agents/[id]/index";
const reopened = new Set<(id: string) => void>();

/** A tab's stack says which of its routes present (sheets, covers): `TabStack`'s `presented`. */
export function presents(names: string[]): void {
  for (const name of names) presented.add(name);
}

/** The root layout hands over the navigation, for `closeSheets` to look through. */
export function useFollowNavigation(): void {
  const ref = useNavigationContainerRef();
  useEffect(() => {
    container = ref;
  }, [ref]);
}

/**
 * The screen in front once the sheets and covers are closed, and the stacks on the way to it
 * whose top routes present them.
 */
function front(): { route?: State["routes"][number]; sheets: { key: string; count: number }[] } {
  const sheets: { key: string; count: number }[] = [];
  let route: State["routes"][number] | undefined;
  let state: State | undefined = container?.isReady() ? container.getRootState() : undefined;
  while (state) {
    const top = state.index ?? state.routes.length - 1;
    let under = top;
    while (under > 0 && presented.has(state.routes[under].name)) under -= 1;
    if (under < top) sheets.push({ key: state.key, count: top - under });
    route = state.routes[under];
    state = route?.state as State | undefined;
  }
  return { route, sheets };
}

/**
 * Closes the sheets and covers in front, Settings among them, so what opens next isn't left
 * behind them (a link, a notification's chat, `openChat`).
 */
export function closeSheets(): void {
  for (const { key, count } of front().sheets)
    container?.dispatch({ type: "POP", payload: { count }, target: key });
}

/** The chat on screen hears it was opened again (a notification's), to show its end. */
export function onChatReopened(listener: (id: string) => void): () => void {
  reopened.add(listener);
  return () => reopened.delete(listener);
}

/** A chat waiting for the sheets in front of it to close, to open once they have. */
let waiting: { cancel: () => void } | null = null;

/** Gives up on the chat waiting to open: the sheet in front stayed ("Keep editing"). */
export function cancelPendingOpen(): void {
  waiting?.cancel();
}

const sheetCount = () => front().sheets.reduce((sum, { count }) => sum + count, 0);

/**
 * Opens a chat in the Chats tab, over its list, from wherever you are: in place of the chat on
 * screen, or, when it's that chat, at its end. With sheets in front, once they've closed: false
 * when one stays (a dirty Scheduled editor kept) or you go elsewhere first.
 */
export function openChat(
  id: string,
  { morph = false }: { morph?: boolean } = {},
): boolean | Promise<boolean> {
  cancelPendingOpen();
  if (front().sheets.length === 0) return show(id, morph);
  const before = sheetCount();
  closeSheets();
  if (!container || front().sheets.length === 0) return show(id, morph);
  // Expo Router applies the POP later, and a guarded sheet asks first: wait for it to close.
  const nav = container;
  return new Promise<boolean>((resolve, reject) => {
    const off = nav.addListener("state", () => {
      const left = sheetCount();
      if (left > 0) return left > before ? finish(false) : undefined;
      let opened: boolean;
      try {
        opened = show(id, morph);
      } catch (error) {
        stop();
        return reject(error);
      }
      finish(opened);
    });
    const stop = () => {
      off();
      waiting = null;
    };
    const finish = (opened: boolean) => {
      stop();
      resolve(opened);
    };
    waiting = { cancel: () => finish(false) };
  });
}

function show(id: string, morph: boolean): boolean {
  const { route } = front();
  const shown = route?.name === CHAT ? (route.params as { id?: string } | undefined)?.id : null;
  if (shown === id) {
    for (const listener of reopened) listener(id);
    return true;
  }
  const params = morph ? { id, focusComposer: "manual", entrance: "ask" } : { id };
  if (shown) router.replace({ pathname: "/agents/[id]", params });
  else router.navigate({ pathname: "/agents/[id]", params });
  return true;
}

/** New chat with the selected agent, or agent setup when there isn't one yet. */
export function useAsk(open: (id: string) => void = openChat): () => void {
  const selected = useAgentProviders().data?.selected;
  return () => {
    haptics.tap();
    if (selected) open(newChat(selected));
    else router.navigate("/settings/agents/new");
  };
}
