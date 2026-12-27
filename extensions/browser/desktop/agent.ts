import * as Effect from "effect/Effect";
import { attempt, evaluate } from "@otter/shared/effects";
/**
 * The agents' hands on the browser: Chrome's DevTools protocol on each tab, as Aside's agent and
 * Playwright drive Chromium. Pages are read frame by frame, cross-site ones (an extension's
 * menu in the page, 1Password's) through their own sessions, and clicks and keys go in as the
 * user's own input would (trusted), which extensions such as 1Password require.
 */
import { webContents, type WebContents } from "electron";

import { capture } from "./agent/capture.ts";
import { click, press, scroll, type } from "./agent/input.ts";
import { settle } from "./agent/navigation.ts";
import {
  UNRESPONSIVE,
  active,
  agentTab,
  assignOwner,
  attach,
  holdForUser,
  letAgentsIn,
  ownerOf,
  replaceOwners,
  send,
  tab,
  userControls,
  type Attached,
} from "./agent/session.ts";
import { snapshotOf, textOf } from "./agent/snapshot.ts";
import { diagnosticsReport } from "./diagnostics.ts";
import { createTab, currentTabId, openTabIds } from "./extensions/tabs.ts";
import { host } from "./host.ts";
import { handleBrowser } from "./ipc.ts";

export { agentDrives, holdForUser, letAgentsIn } from "./agent/session.ts";
function snapshot(tabId: unknown) {
  return evaluate(() => agentTab(tabId)).pipe(Effect.flatMap(snapshotOf));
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

export function runAgentBrowser(command: string, args: Record<string, unknown>): Promise<unknown> {
  const pageId = typeof args.tabId === "number" ? args.tabId : undefined;
  const work = run(command, args).pipe(
    Effect.timeoutOrElse({
      duration: command === "open" || command === "navigate" ? "60 seconds" : "30 seconds",
      orElse: () => Effect.fail(new Error(UNRESPONSIVE)),
    }),
  );
  if (pageId === undefined) return Effect.runPromise(work);
  working(pageId, 1);
  return Effect.runPromise(work.pipe(Effect.ensuring(Effect.sync(() => working(pageId, -1)))));
}

type CommandArgs = Record<string, unknown>;

const withScheme = (url: string) => (/^[a-z-]+:/i.test(url) ? url : `https://${url}`);

const takeTab = Effect.fnUntraced(function* ({ tabId }: CommandArgs, chatId: string | undefined) {
  const contents = yield* evaluate(() => tab(tabId));
  if (!chatId) return yield* Effect.fail(new Error("Only a chat can take a tab."));
  if (ownerOf(contents.id) !== chatId) {
    assignOwner(contents.id, chatId);
    host().broadcast("browser:takeTab", { webContentsId: contents.id, chatId });
  }
  letAgentsIn(contents.id);
  return yield* snapshot(tabId);
});

const openTab = Effect.fnUntraced(function* ({ url }: CommandArgs, chatId: string | undefined) {
  const tabId = yield* attempt(() => createTab(withScheme(String(url ?? "")), true, chatId));
  if (tabId === null) return yield* Effect.fail(new Error("Couldn't open that page."));
  yield* evaluate(() => mayUse(tabId, chatId));
  const page = yield* evaluate(() => agentTab(tabId));
  yield* settle(page);
  return yield* snapshotOf(page);
});

function startNavigation(contents: WebContents, target: string): Promise<void> | undefined {
  if (target === "back") contents.navigationHistory.goBack();
  else if (target === "forward") contents.navigationHistory.goForward();
  else return contents.loadURL(withScheme(target)).catch(() => {});
  return undefined;
}

/**
 * A page whose script never ends holds the process its site's next page would load in: stop it,
 * before the navigation starts. After T3 Code's leaveBusyPage (apps/desktop/src/preview/Manager.ts, MIT).
 */
const leaveBusyPage = (page: Attached) =>
  send(page, "Runtime.evaluate", { expression: "0" }).pipe(
    Effect.timeoutOrElse({
      duration: "1 second",
      orElse: () =>
        Effect.sync(() => {
          void page.contents.debugger.sendCommand("Runtime.terminateExecution").catch(() => {});
        }),
    }),
    Effect.ignore,
  );

const navigate = Effect.fnUntraced(function* ({ tabId, url }: CommandArgs) {
  const page = yield* attach(yield* evaluate(() => agentTab(tabId)));
  yield* leaveBusyPage(page);
  yield* active(page);
  yield* settle(page, yield* evaluate(() => startNavigation(page.contents, String(url ?? ""))));
  return yield* snapshotOf(page);
});

const withInput = (perform: (page: Attached, args: CommandArgs) => Effect.Effect<void, Error>) =>
  Effect.fnUntraced(function* (args: CommandArgs) {
    const page = yield* attach(yield* evaluate(() => agentTab(args.tabId)));
    yield* active(page);
    yield* perform(page, args);
    yield* settle(page);
    return yield* snapshotOf(page);
  });

const screenshot = Effect.fnUntraced(function* ({ tabId }: CommandArgs) {
  const image = yield* capture(yield* evaluate(() => agentTab(tabId)));
  return { image: image.toPNG().toString("base64"), mimeType: "image/png" };
});

/** Models send null for what they leave out. */
const read = ({ tabId, ref, text, offset }: CommandArgs) =>
  text === true || (ref ?? offset ?? undefined) !== undefined
    ? evaluate(() => agentTab(tabId)).pipe(
        Effect.flatMap((page) => textOf(page, ref ?? undefined, offset ?? undefined)),
      )
    : snapshot(tabId);

type Command = (args: CommandArgs, chatId: string | undefined) => Effect.Effect<unknown, Error>;

const commands = new Map<string, Command>([
  ["tabs", (_args, chatId) => evaluate(() => tabs(chatId))],
  ["take", takeTab],
  ["open", openTab],
  ["snapshot", read],
  ["navigate", navigate],
  ["click", withInput(click)],
  ["type", withInput(type)],
  ["press", withInput((page, { key }) => press(page, key))],
  ["scroll", withInput(scroll)],
  ["screenshot", screenshot],
  [
    "diagnostics",
    ({ tabId }) => evaluate(() => diagnosticsReport({ tab: tab(tabId).id, minutes: 60 })),
  ],
]);

const run = Effect.fnUntraced(function* (
  command: string,
  args: CommandArgs,
): Effect.fn.Return<unknown, Error> {
  const chatId = typeof args.chatId === "string" ? args.chatId : undefined;
  if (args.tabId !== undefined) yield* evaluate(() => mayUse(args.tabId, chatId));
  const perform = commands.get(command);
  if (!perform) return yield* Effect.fail(new Error(`No browser command "${command}".`));
  return yield* perform(args, chatId);
});
