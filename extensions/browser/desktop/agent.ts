/**
 * The agents' hands on the browser: Chrome's DevTools protocol on each tab, as Aside's agent and
 * Playwright drive Chromium. Pages are read frame by frame, cross-site ones (an extension's
 * menu in the page, 1Password's) through their own sessions, and clicks and keys go in as the
 * user's own input would (trusted), which extensions such as 1Password require.
 */
import { webContents } from "electron";

import { click, press, scroll, type } from "./agent/input.ts";
import { settle } from "./agent/navigation.ts";
import {
  agentTab,
  assignOwner,
  attach,
  holdForUser,
  letAgentsIn,
  ownerOf,
  replaceOwners,
  tab,
  userControls,
} from "./agent/session.ts";
import { snapshotOf } from "./agent/snapshot.ts";
import { diagnosticsReport } from "./diagnostics.ts";
import { createTab, currentTabId, openTabIds } from "./extensions/tabs.ts";
import { host } from "./host.ts";
import { handleBrowser } from "./ipc.ts";

export { agentDrives, holdForUser, letAgentsIn } from "./agent/session.ts";
export function snapshot(tabId: unknown): Promise<string> {
  return snapshotOf(agentTab(tabId));
}

export function setupAgentBrowser(): void {
  handleBrowser("browser:owners", (_event, list) => replaceOwners(list));
  handleBrowser("browser:holdForUser", (_event, webContentsId: unknown) =>
    holdForUser(tab(webContentsId).id),
  );
  handleBrowser("browser:letAgentsIn", (_event, webContentsId: unknown) =>
    letAgentsIn(tab(webContentsId).id),
  );
}

/** A chat works in the user's tabs and its own, never another chat's. */
function mayUse(tabId: unknown, chatId: string | undefined): void {
  const owner = typeof tabId === "number" ? ownerOf(tabId) : undefined;
  if (owner && owner !== chatId) throw new Error("That tab is another chat's.");
}

function tabs(chatId: string | undefined) {
  const active = currentTabId();
  return openTabIds().flatMap((id) => {
    const owner = ownerOf(id);
    if (owner && owner !== chatId) return [];
    const contents = webContents.fromId(id);
    if (!contents || contents.isDestroyed()) return [];
    return [
      {
        tabId: id,
        url: contents.getURL(),
        title: contents.getTitle(),
        owner: owner ? "chat" : "user",
        ...(!owner && id === active && { active: true }),
        ...(userControls(id) && { control: "user" }),
      },
    ];
  });
}

const busy = new Map<number, number>();

/** The tab shows its agent at work while a command runs in it. */
function working(pageId: number, delta: 1 | -1): void {
  const n = (busy.get(pageId) ?? 0) + delta;
  if (n > 0) busy.set(pageId, n);
  else busy.delete(pageId);
  host().broadcast("browser:agentWorking", { webContentsId: pageId, working: n > 0 });
}

export async function runAgentBrowser(
  command: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const pageId = typeof args.tabId === "number" ? args.tabId : undefined;
  if (pageId === undefined) return run(command, args);
  working(pageId, 1);
  try {
    return await run(command, args);
  } finally {
    working(pageId, -1);
  }
}

async function run(command: string, args: Record<string, unknown>): Promise<unknown> {
  const chatId = typeof args.chatId === "string" ? args.chatId : undefined;
  if (args.tabId !== undefined) mayUse(args.tabId, chatId);
  switch (command) {
    case "tabs":
      return tabs(chatId);
    case "take": {
      const contents = tab(args.tabId);
      if (!chatId) throw new Error("Only a chat can take a tab.");
      if (ownerOf(contents.id) !== chatId) {
        assignOwner(contents.id, chatId);
        host().broadcast("browser:takeTab", { webContentsId: contents.id, chatId });
      }
      letAgentsIn(contents.id);
      return snapshot(args.tabId);
    }
    case "open": {
      const url = String(args.url ?? "");
      const tabId = await createTab(/^[a-z-]+:/i.test(url) ? url : `https://${url}`, true, chatId);
      if (tabId === null) throw new Error("Couldn't open that page.");
      mayUse(tabId, chatId);
      const page = agentTab(tabId);
      await settle(page);
      return snapshotOf(page);
    }
    case "snapshot":
      return snapshot(args.tabId);
    case "navigate":
    case "click":
    case "type":
    case "press":
    case "scroll": {
      const page = await attach(agentTab(args.tabId));
      page.signal.throwIfAborted();
      let navigation: Promise<void> | undefined;
      if (command === "navigate") {
        const { contents } = page;
        const url = String(args.url ?? "");
        if (url === "back") contents.navigationHistory.goBack();
        else if (url === "forward") contents.navigationHistory.goForward();
        else
          navigation = contents
            .loadURL(/^[a-z-]+:/i.test(url) ? url : `https://${url}`)
            .catch(() => {});
      } else if (command === "click") await click(page, args);
      else if (command === "type") await type(page, args);
      else if (command === "press") await press(page, args.key);
      else await scroll(page, args);
      await settle(page, navigation);
      return snapshotOf(page);
    }
    case "screenshot": {
      const { contents, signal } = agentTab(args.tabId);
      const [width] = (await contents.executeJavaScript("[innerWidth]")) as number[];
      signal.throwIfAborted();
      const image = (await contents.capturePage()).resize({ width: width! });
      signal.throwIfAborted();
      return { image: image.toPNG().toString("base64"), mimeType: "image/png" };
    }
    case "diagnostics":
      return diagnosticsReport({ tab: tab(args.tabId).id, minutes: 60 });
  }
  throw new Error(`No browser command "${command}".`);
}
