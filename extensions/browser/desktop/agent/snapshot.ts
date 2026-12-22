import * as Option from "effect/Option";
import * as S from "effect/Schema";

import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import { getBrowserSession } from "../session.ts";
import { readFrame } from "./read-frame.ts";
import {
  active,
  attach,
  send,
  type AgentTab,
  type Attached,
  type Session,
  type Frame,
} from "./session.ts";

const WORLD = "otter-agent";
const MAX_SNAPSHOT = 40_000;

/** Snapshots are numbered for the app's life: a ref outlives the debugger reattaching. */
let snapshots = 0;

type FrameNode = {
  frame: { id: string; url: string };
  childFrames?: readonly FrameNode[] | undefined;
};
const frameNode: S.Decoder<FrameNode> = S.Struct({
  frame: S.Struct({
    id: S.String,
    url: S.String.pipe(
      S.withDecodingDefault(Effect.succeed("")),
      S.catchDecoding(() => Effect.succeed(Option.some(""))),
    ),
  }),
  childFrames: S.optional(S.Array(S.suspend(() => frameNode))),
});
const readTree = S.decodeUnknownEffect(S.Struct({ frameTree: frameNode }));
/** Every frame of the tab, each in the session its process answers on, with an isolated world to read it. */
const frames = Effect.fnUntraced(function* (state: Attached): Effect.fn.Return<Frame[], Error> {
  const found: Frame[] = [];
  const visit = Effect.fnUntraced(function* (session: Session) {
    const tree: unknown = yield* send(state, "Page.getFrameTree", {}, session);
    const { frameTree } = yield* readTree(tree);
    const walk = Effect.fnUntraced(function* (
      node: FrameNode,
      root: boolean,
    ): Effect.fn.Return<void, Error> {
      const own = state.frameSessions.get(node.frame.id);
      if (own && !root) return; // a cross-site frame: read in its own session
      const world = yield* Effect.result(
        send(
          state,
          "Page.createIsolatedWorld",
          { frameId: node.frame.id, worldName: WORLD, grantUniveralAccess: false },
          session,
        ),
      );
      if (world._tag === "Success" && typeof world.success?.executionContextId === "number") {
        found.push({
          frameId: node.frame.id,
          session,
          url: node.frame.url,
          contextId: world.success.executionContextId,
        });
      }
      for (const child of node.childFrames ?? []) yield* walk(child, false);
    });
    yield* walk(frameTree, true);
  });
  yield* visit(undefined);
  for (const { session } of state.frameSessions.values()) yield* visit(session).pipe(Effect.ignore);
  return found;
});

const extensionName = (url: string) => {
  const id = /^chrome-extension:\/\/([a-p]{32})\//.exec(url)?.[1];
  return id ? getBrowserSession().extensions.getExtension(id)?.name : undefined;
};

export function snapshotOf(page: AgentTab) {
  return Semaphore.withPermit(page.snapshots, takeSnapshot(page));
}

const takeSnapshot = Effect.fnUntraced(function* (page: AgentTab): Effect.fn.Return<string, Error> {
  const { contents } = page;
  const state = yield* attach(page);
  state.frames = yield* frames(state);
  yield* active(page);
  const taken = ++snapshots;
  state.snapshot = taken;
  const parts: string[] = [`Tab ${contents.id}: ${contents.getTitle()} (${contents.getURL()})`];
  for (const [index, frame] of state.frames.entries()) {
    const { result, exceptionDetails } = yield* send(
      state,
      "Runtime.evaluate",
      {
        expression: `(${readFrame.toString()})(${JSON.stringify(`s${taken}f${index}`)})`,
        contextId: frame.contextId,
        returnByValue: true,
      },
      frame.session,
    ).pipe(Effect.orElseSucceed(() => ({ result: { value: "" } })));
    if (exceptionDetails || typeof result?.value !== "string" || !result.value) continue;
    const name = extensionName(frame.url);
    const heading =
      index === 0
        ? ""
        : name
          ? `\nframe [extension="${name}"] (${frame.url})`
          : `\nframe (${frame.url})`;
    parts.push(`${heading}${heading ? "\n" : ""}${result.value}`);
  }
  yield* active(page);
  const text = parts.join("\n");
  return text.length > MAX_SNAPSHOT
    ? `${text.slice(0, MAX_SNAPSHOT)}\n… (cut: the page is long; scroll and snapshot again)`
    : text;
});
