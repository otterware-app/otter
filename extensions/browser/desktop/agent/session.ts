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

export type AgentTab = { contents: WebContents; signal: AbortSignal };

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
  ready: Promise<void>;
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
const releases = new Map<number, Promise<void>>();
const watched = new WeakSet<WebContents>();
const control = new WeakMap<WebContents, AbortController>();
const owners = new Map<number, string>();
export const ownerOf = (id: number) => owners.get(id);
export const userControls = (id: number) => held.has(id);

const HELD =
  "The user has taken control of this tab: ask them to let you back in, or take it with browser_take.";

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
  lifetime?.abort(new Error(reason));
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
    lifetime = new AbortController();
    control.set(contents, lifetime);
  }
  return { contents, signal: lifetime.signal };
}

export async function send(page: AgentTab, method: string, params: object = {}, session?: Session) {
  page.signal.throwIfAborted();
  const result = await page.contents.debugger.sendCommand(method, params, session);
  page.signal.throwIfAborted();
  return result;
}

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

export async function attach(page: AgentTab): Promise<Attached> {
  const { contents, signal } = page;
  signal.throwIfAborted();
  const id = contents.id;
  const releasing = releases.get(id);
  if (releasing) await releasing;
  signal.throwIfAborted();
  const debug = contents.debugger;
  const existing = attached.get(id);
  if (existing && !debug.isAttached()) {
    stopControl(contents, "The tab's debugger detached.");
    forget(id);
    showControl(id);
    signal.throwIfAborted();
  }
  if (existing) {
    await existing.ready;
    signal.throwIfAborted();
    return existing;
  }
  if (extensionDebugs(id)) {
    throw new Error("An extension is debugging this tab: use another tab.");
  }
  const owned = !debug.isAttached();
  if (owned) debug.attach("1.3");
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
      void autoAttach(params.sessionId);
    } else if (method === "Target.detachedFromTarget") {
      for (const [frameId, frame] of state.frameSessions) {
        if (frame.session === params.sessionId) state.frameSessions.delete(frameId);
      }
    }
  };
  const state: Attached = {
    ...page,
    ready: Promise.resolve(),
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
    ).catch(() => {});
  state.ready = (async () => {
    await autoAttach();
    signal.throwIfAborted();
    // Mark focus before sending it so a simultaneous handback can undo it.
    state.focused = true;
    await send(state, "Emulation.setFocusEmulationEnabled", { enabled: true }).then(
      () => record({ event: "emulation", tab: id, focus: true }),
      () => {
        state.focused = false;
      },
    );
    signal.throwIfAborted();
  })();
  await state.ready;
  signal.throwIfAborted();
  return state;
}

const detachReason = (reason: unknown) =>
  typeof reason === "string" && /^[\w -]{1,40}$/.test(reason) ? reason : "other";

function relinquish(contents: WebContents, reason: string) {
  const id = contents.id;
  stopControl(contents, reason);
  let releasing = releases.get(id);
  if (!releasing) {
    releasing = release(id, contents).finally(() => releases.delete(id));
    releases.set(id, releasing);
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
    void relinquish(contents, "The tab changed owners.").then(() => {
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
  await relinquish(contents, HELD);
  if (contents.isDestroyed() || !held.has(tabId)) return;
  record({ event: "control", tab: tabId, control: "user" });
  showControl(tabId);
}

async function release(tabId: number, contents: WebContents) {
  const state = forget(tabId);
  if (!state || contents.isDestroyed() || !contents.debugger.isAttached()) return;
  const debug = contents.debugger;
  let detached = false;
  const detachedEarly = () => {
    detached = true;
  };
  debug.once("detach", detachedEarly);
  const current = () => !detached && !contents.isDestroyed() && debug.isAttached();
  const direct = async (method: string, params: object, session?: Session) => {
    if (!current()) return;
    try {
      await debug.sendCommand(method, params, session);
    } catch {
      // The page can leave before cleanup is delivered.
    }
  };
  try {
    if (state.focused) await direct("Emulation.setFocusEmulationEnabled", { enabled: false });
    for (const frame of state.frames) {
      await direct(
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
}

/** Lets agents use a tab the user held: they attach afresh, with new refs, when next asked to. */
export function letAgentsIn(tabId: number): void {
  if (!held.delete(tabId)) return;
  record({ event: "control", tab: tabId, control: "agents" });
  showControl(tabId);
}
