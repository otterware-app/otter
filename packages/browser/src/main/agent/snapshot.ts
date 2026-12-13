import { getBrowserSession } from "../browser.ts";
import { readFrame } from "./read-frame.ts";
import { attach, send, type AgentTab, type Attached, type Session, type Frame } from "./session.ts";

const WORLD = "otter-agent";
const MAX_SNAPSHOT = 40_000;

/** Snapshots are numbered for the app's life: a ref outlives the debugger reattaching. */
let snapshots = 0;

type FrameNode = { frame: { id: string; url: string }; childFrames?: FrameNode[] };

/** Every frame of the tab, each in the session its process answers on, with an isolated world to read it. */
async function frames(state: Attached): Promise<Frame[]> {
  const found: Frame[] = [];
  const visit = async (session: Session) => {
    const { frameTree } = (await send(state, "Page.getFrameTree", {}, session)) as {
      frameTree: FrameNode;
    };
    const walk = async (node: FrameNode, root: boolean) => {
      const own = state.frameSessions.get(node.frame.id);
      if (own && !root) return; // a cross-site frame: read in its own session
      try {
        const { executionContextId } = await send(
          state,
          "Page.createIsolatedWorld",
          { frameId: node.frame.id, worldName: WORLD, grantUniveralAccess: false },
          session,
        );
        found.push({
          frameId: node.frame.id,
          session,
          url: node.frame.url,
          contextId: executionContextId,
        });
      } catch {
        // A frame gone or not yet loaded.
      }
      for (const child of node.childFrames ?? []) await walk(child, false);
    };
    await walk(frameTree, true);
  };
  await visit(undefined);
  for (const { session } of state.frameSessions.values()) await visit(session).catch(() => {});
  return found;
}

const extensionName = (url: string) => {
  const id = /^chrome-extension:\/\/([a-p]{32})\//.exec(url)?.[1];
  return id ? getBrowserSession().extensions.getExtension(id)?.name : undefined;
};

// The queue belongs to the current period of control. A handback starts a fresh queue.
const snapshotting = new WeakMap<AbortSignal, Promise<string>>();

export function snapshotOf(page: AgentTab): Promise<string> {
  const { signal } = page;
  const before = snapshotting.get(signal) ?? Promise.resolve();
  const next = before.catch(() => {}).then(() => takeSnapshot(page));
  snapshotting.set(signal, next);
  const done = () => {
    if (snapshotting.get(signal) === next) snapshotting.delete(signal);
  };
  void next.then(done, done);
  return next;
}

async function takeSnapshot(page: AgentTab): Promise<string> {
  const { contents, signal } = page;
  const state = await attach(page);
  state.frames = await frames(state);
  signal.throwIfAborted();
  const taken = ++snapshots;
  state.snapshot = taken;
  const parts: string[] = [`Tab ${contents.id}: ${contents.getTitle()} (${contents.getURL()})`];
  for (const [index, frame] of state.frames.entries()) {
    const { result, exceptionDetails } = await send(
      state,
      "Runtime.evaluate",
      {
        expression: `(${readFrame.toString()})(${JSON.stringify(`s${taken}f${index}`)})`,
        contextId: frame.contextId,
        returnByValue: true,
      },
      frame.session,
    ).catch(() => ({ result: { value: "" } }));
    if (exceptionDetails || !result.value) continue;
    const name = extensionName(frame.url);
    const heading =
      index === 0
        ? ""
        : name
          ? `\nframe [extension="${name}"] (${frame.url})`
          : `\nframe (${frame.url})`;
    parts.push(`${heading}${heading ? "\n" : ""}${result.value}`);
  }
  signal.throwIfAborted();
  const text = parts.join("\n");
  return text.length > MAX_SNAPSHOT
    ? `${text.slice(0, MAX_SNAPSHOT)}\n… (cut: the page is long; scroll and snapshot again)`
    : text;
}
