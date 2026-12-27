import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Semaphore from "effect/Semaphore";
import { attempt, evaluate } from "@otter/shared/effects";
import { webContents, type WebContents } from "electron";

import { getBrowserSession } from "../session.ts";
import { record, setInstrumented } from "../diagnostics.ts";
import { extensionDebugs } from "../extensions/debugger.ts";
import { host } from "../host.ts";

export type Session = string | undefined;

export type Frame = {
  frameId: string;
  /** The DevTools session the frame's process answers on; undefined: the tab's own. */
  session: Session;
  url: string;
  contextId: number;
};

export type AgentTab = {
  contents: WebContents;
  stopped: Deferred.Deferred<never, Error>;
  snapshots: Semaphore.Semaphore;
};

export type Attached = AgentTab & {
  /** Cross-site frames' sessions, by the frame (target) id they show. */
  frameSessions: Map<string, { session: string; parent: Session }>;
  /** The frames of the last snapshot, by their index in its refs. */
  frames: Frame[];
  /** Which snapshot the refs are from: refs of an older one (another agent's) are refused. */
  snapshot: number;
  /** The debugger was attached here, not found attached: ours to detach. */
  owned: boolean;
  /** Pages in the tab behave as focused (Emulation), until released. */
  focused: boolean;
  ready: Deferred.Deferred<void, Error>;
  /** Stops listening to the tab's debugger. */
  stop: () => void;
};

const attached = new Map<number, Attached>();

/**
 * Tabs the user has taken control of: no agent attaches to them, nor acts in them, until the
 * user lets agents back in or a chat takes the tab (browser_take, which the user approves).
 */
const held = new Set<number>();
/** Tabs whose debugger is being handed back: still the agents' until it's detached. */
const releases = new Map<number, Fiber.Fiber<void>>();
const watched = new WeakSet<WebContents>();
const control = new WeakMap<WebContents, AgentTab>();
const owners = new Map<number, string>();
export const ownerOf = (id: number) => owners.get(id);
export const userControls = (id: number) => held.has(id);

const HELD =
  "The user has taken control of this tab: ask them to let you back in, or take it with browser_take.";

export const UNRESPONSIVE =
  "This page isn't responding. What you asked of it may still happen: read the tab before trying " +
  "again, or load it afresh with browser_navigate.";

const answered = Effect.timeoutOrElse({
  duration: "10 seconds",
  orElse: () => Effect.fail(new Error(UNRESPONSIVE)),
});

export function tab(tabId: unknown): WebContents {
  const contents = typeof tabId === "number" ? webContents.fromId(tabId) : undefined;
  if (!contents || contents.isDestroyed() || contents.session !== getBrowserSession()) {
    throw new Error("No such tab: list them with browser_tabs.");
  }
  return contents;
}

function stopControl(contents: WebContents, reason: string) {
  const lifetime = control.get(contents);
  control.delete(contents);
  if (lifetime) Deferred.doneUnsafe(lifetime.stopped, Effect.fail(new Error(reason)));
}

function watch(contents: WebContents) {
  if (watched.has(contents)) return;
  watched.add(contents);
  const id = contents.id;
  contents.once("destroyed", () => {
    stopControl(contents, "The tab closed.");
    forget(id);
    held.delete(id);
    owners.delete(id);
  });
}

// A brief handback invalidates even queued work, before the tab has a debugger.
export function agentTab(tabId: unknown): AgentTab {
  const contents = tab(tabId);
  if (held.has(contents.id)) throw new Error(HELD);
  watch(contents);
  let lifetime = control.get(contents);
  if (!lifetime) {
    lifetime = { contents, stopped: Deferred.makeUnsafe(), snapshots: Semaphore.makeUnsafe(1) };
    control.set(contents, lifetime);
  }
  return lifetime;
}

export const active = (page: AgentTab) =>
  Deferred.isDoneUnsafe(page.stopped) ? Deferred.await(page.stopped) : Effect.void;

export const send = Effect.fnUntraced(function* (
  page: AgentTab,
  method: string,
  params: object = {},
  session?: Session,
) {
  yield* active(page);
  const result = yield* attempt(() =>
    page.contents.debugger.sendCommand(method, params, session),
  ).pipe(answered);
  yield* active(page);
  return result;
});

/** Asked of the frame: `webContents.executeJavaScript` waits for the page to finish loading. */
export const evaluateInPage = (page: AgentTab, expression: string) =>
  attempt((): Promise<unknown> => page.contents.mainFrame.executeJavaScript(expression)).pipe(
    answered,
  );

/** A tab the agents' tools are driving (an extension can't debug it meanwhile, nor they one it debugs). */
export const agentDrives = (tabId: number): boolean => attached.has(tabId) || releases.has(tabId);

/** Who has the tab, as its toolbar shows: an agent's debugger, the user (held), or nobody. */
function showControl(tabId: number): void {
  const control = held.has(tabId) ? "user" : attached.has(tabId) ? "agent" : null;
  host().broadcast("browser:agentControl", { webContentsId: tabId, control });
}

function forget(tabId: number): Attached | undefined {
  const state = attached.get(tabId);
  if (!state) return undefined;
  attached.delete(tabId);
  state.stop();
  setInstrumented(tabId, false);
  return state;
}

export const attach = Effect.fnUntraced(function* (page: AgentTab) {
  const { contents } = page;
  yield* active(page);
  const id = contents.id;
  const releasing = releases.get(id);
  if (releasing) yield* Fiber.join(releasing);
  yield* active(page);
  const debug = contents.debugger;
  const existing = attached.get(id);
  if (existing && !debug.isAttached()) {
    stopControl(contents, "The tab's debugger detached.");
    forget(id);
    showControl(id);
    yield* active(page);
  }
  if (existing) {
    yield* Deferred.await(existing.ready);
    yield* active(page);
    return existing;
  }
  if (extensionDebugs(id)) {
    return yield* Effect.fail(new Error("An extension is debugging this tab: use another tab."));
  }
  const owned = !debug.isAttached();
  if (owned) yield* evaluate(() => debug.attach("1.3"));
  const onDetach = (_event: unknown, reason: string) => {
    if (attached.get(id) !== state) return;
    stopControl(contents, "The tab's debugger detached.");
    forget(id);
    record({ event: "debugger", tab: id, state: "detached", reason: detachReason(reason) });
    showControl(id);
  };
  const onMessage = (
    _event: unknown,
    method: string,
    params: { sessionId?: string; targetInfo?: { type: string; targetId: string } },
    sessionId: string,
  ) => {
    if (!params?.sessionId) return;
    if (method === "Target.attachedToTarget" && params.targetInfo?.type === "iframe") {
      state.frameSessions.set(params.targetInfo.targetId, {
        session: params.sessionId,
        parent: sessionId || undefined,
      });
      Effect.runFork(autoAttach(params.sessionId));
    } else if (method === "Target.detachedFromTarget") {
      for (const [frameId, frame] of state.frameSessions) {
        if (frame.session === params.sessionId) state.frameSessions.delete(frameId);
      }
    }
  };
  const state: Attached = {
    ...page,
    ready: Deferred.makeUnsafe(),
    frameSessions: new Map(),
    frames: [],
    snapshot: 0,
    owned,
    focused: false,
    stop: () => {
      debug.off("detach", onDetach);
      debug.off("message", onMessage);
    },
  };
  debug.on("detach", onDetach);
  debug.on("message", onMessage);
  attached.set(id, state);
  setInstrumented(id, true);
  record({ event: "debugger", tab: id, state: "attached", owned });
  showControl(id);
  const autoAttach = (session?: string) =>
    send(
      state,
      "Target.setAutoAttach",
      { autoAttach: true, waitForDebuggerOnStart: false, flatten: true },
      session,
    ).pipe(Effect.ignore);
  const initialize = Effect.gen(function* () {
    yield* autoAttach();
    yield* active(page);
    // Mark focus before sending it so a simultaneous handback can undo it.
    state.focused = true;
    const focus = yield* Effect.result(
      send(state, "Emulation.setFocusEmulationEnabled", { enabled: true }),
    );
    if (focus._tag === "Success") record({ event: "emulation", tab: id, focus: true });
    // Unanswered, it may still apply.
    else if (focus.failure.message !== UNRESPONSIVE) state.focused = false;
    yield* active(page);
  });
  yield* Deferred.into(initialize, state.ready);
  yield* Deferred.await(state.ready);
  yield* active(page);
  return state;
});

const detachReason = (reason: unknown) =>
  typeof reason === "string" && /^[\w -]{1,40}$/.test(reason) ? reason : "other";

function relinquish(contents: WebContents, reason: string) {
  const id = contents.id;
  stopControl(contents, reason);
  let releasing = releases.get(id);
  if (!releasing) {
    releasing = Effect.runFork(release(id, contents));
    releases.set(id, releasing);
    releasing.addObserver(() => releases.delete(id));
  }
  return releasing;
}

export function assignOwner(id: number, owner: string | undefined) {
  if (owners.get(id) === owner) return;
  const contents = webContents.fromId(id);
  if (!contents || contents.isDestroyed() || contents.session !== getBrowserSession()) return;
  watch(contents);
  if (owner) owners.set(id, owner);
  else owners.delete(id);
  if (control.has(contents))
    relinquish(contents, "The tab changed owners.").addObserver(() => {
      if (!contents.isDestroyed()) showControl(id);
    });
}

export function replaceOwners(list: unknown) {
  if (!Array.isArray(list)) return;
  const next = new Map<number, string>();
  for (const entry of list) {
    if (
      !Array.isArray(entry) ||
      typeof entry[0] !== "number" ||
      typeof entry[1] !== "string" ||
      !entry[1]
    )
      return;
    next.set(entry[0], entry[1]);
  }
  for (const id of owners.keys()) if (!next.has(id)) assignOwner(id, undefined);
  for (const [id, owner] of next) assignOwner(id, owner);
}

/**
 * Gives a tab back to the user: undoes what the agents' tools set in it (focus emulation, the
 * refs in its frames) and detaches the debugger if they attached it, never one an extension or
 * DevTools holds. Agents stay out of it until `letAgentsIn` or a chat takes it again.
 */
export async function holdForUser(tabId: number): Promise<void> {
  const contents = webContents.fromId(tabId);
  if (!contents || contents.isDestroyed()) return;
  watch(contents);
  held.add(tabId);
  await Effect.runPromise(Fiber.join(relinquish(contents, HELD)));
  if (contents.isDestroyed() || !held.has(tabId)) return;
  record({ event: "control", tab: tabId, control: "user" });
  showControl(tabId);
}

const release = Effect.fnUntraced(function* (tabId: number, contents: WebContents) {
  const state = forget(tabId);
  if (!state || contents.isDestroyed() || !contents.debugger.isAttached()) return;
  const debug = contents.debugger;
  let detached = false;
  const detachedEarly = () => {
    detached = true;
  };
  debug.once("detach", detachedEarly);
  const current = () => !detached && !contents.isDestroyed() && debug.isAttached();
  const direct = (method: string, params: object, session?: Session) =>
    current()
      ? attempt(() => debug.sendCommand(method, params, session)).pipe(Effect.ignore)
      : Effect.void;
  try {
    if (state.focused) yield* direct("Emulation.setFocusEmulationEnabled", { enabled: false });
    for (const frame of state.frames) {
      yield* direct(
        "Runtime.evaluate",
        { expression: "delete globalThis.__otterRefs", contextId: frame.contextId },
        frame.session,
      );
    }
    if (state.owned && current()) {
      try {
        debug.detach();
      } catch {
        // Already gone with its page.
      }
    }
  } finally {
    debug.off("detach", detachedEarly);
  }
  record({ event: "debugger", tab: tabId, state: "released", detached: state.owned });
  if (state.focused) record({ event: "emulation", tab: tabId, focus: false });
});

/** Lets agents use a tab the user held: they attach afresh, with new refs, when next asked to. */
export function letAgentsIn(tabId: number): void {
  if (!held.delete(tabId)) return;
  record({ event: "control", tab: tabId, control: "agents" });
  showControl(tabId);
}
