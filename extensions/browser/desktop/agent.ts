/**
 * The agents' hands on the browser: Chrome's DevTools protocol on each tab, as Aside's agent and
 * Playwright drive Chromium. Pages are read frame by frame, cross-site ones (an extension's
 * menu in the page, 1Password's) through their own sessions, and clicks and keys go in as the
 * user's own input would (trusted), which extensions such as 1Password require.
 */
import { webContents, type WebContents } from "electron";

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
  type Attached,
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

type CommandArgs = Record<string, unknown>;

const withScheme = (url: string) => (/^[a-z-]+:/i.test(url) ? url : `https://${url}`);

async function takeTab({ tabId }: CommandArgs, chatId: string | undefined) {
  const contents = tab(tabId);
  if (!chatId) throw new Error("Only a chat can take a tab.");
  if (ownerOf(contents.id) !== chatId) {
    assignOwner(contents.id, chatId);
    host().broadcast("browser:takeTab", { webContentsId: contents.id, chatId });
  }
  letAgentsIn(contents.id);
  return snapshot(tabId);
}

async function openTab({ url }: CommandArgs, chatId: string | undefined) {
  const tabId = await createTab(withScheme(String(url ?? "")), true, chatId);
  if (tabId === null) throw new Error("Couldn't open that page.");
  mayUse(tabId, chatId);
  const page = agentTab(tabId);
  await settle(page);
  return snapshotOf(page);
}

function startNavigation(contents: WebContents, target: string): Promise<void> | undefined {
  if (target === "back") contents.navigationHistory.goBack();
  else if (target === "forward") contents.navigationHistory.goForward();
  else return contents.loadURL(withScheme(target)).catch(() => {});
  return undefined;
}

async function navigate({ tabId, url }: CommandArgs) {
  const page = await attach(agentTab(tabId));
  page.signal.throwIfAborted();
  await settle(page, startNavigation(page.contents, String(url ?? "")));
  return snapshotOf(page);
}

const withInput =
  (perform: (page: Attached, args: CommandArgs) => Promise<void>) => async (args: CommandArgs) => {
    const page = await attach(agentTab(args.tabId));
    page.signal.throwIfAborted();
    await perform(page, args);
    await settle(page);
    return snapshotOf(page);
  };

async function screenshot({ tabId }: CommandArgs) {
  const { contents, signal } = agentTab(tabId);
  const [width] = (await contents.executeJavaScript("[innerWidth]")) as number[];
  signal.throwIfAborted();
  const image = (await contents.capturePage()).resize({ width: width! });
  signal.throwIfAborted();
  return { image: image.toPNG().toString("base64"), mimeType: "image/png" };
}

type Command = (args: CommandArgs, chatId: string | undefined) => unknown;

const commands = new Map<string, Command>([
  ["tabs", (_args, chatId) => tabs(chatId)],
  ["take", takeTab],
  ["open", openTab],
  ["snapshot", ({ tabId }) => snapshot(tabId)],
  ["navigate", navigate],
  ["click", withInput(click)],
  ["type", withInput(type)],
  ["press", withInput((page, { key }) => press(page, key))],
  ["scroll", withInput(scroll)],
  ["screenshot", screenshot],
  ["diagnostics", ({ tabId }) => diagnosticsReport({ tab: tab(tabId).id, minutes: 60 })],
]);

async function run(command: string, args: CommandArgs): Promise<unknown> {
  const chatId = typeof args.chatId === "string" ? args.chatId : undefined;
  if (args.tabId !== undefined) mayUse(args.tabId, chatId);
  const perform = commands.get(command);
  if (!perform) throw new Error(`No browser command "${command}".`);
  return perform(args, chatId);
}
