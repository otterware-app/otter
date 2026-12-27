import * as Option from "effect/Option";
import * as S from "effect/Schema";

import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import type { WebContents } from "electron";
import { getBrowserSession } from "../session.ts";
import { frameOf } from "./input.ts";
import { readFrame } from "./read-frame.ts";
import { readText } from "./read-text.ts";
import {
  UNRESPONSIVE,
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
/** T3 Code's bound on a page's text (its ServerBrowserPage.ts), here per call. */
const MAX_TEXT = 20_000;
/** An advert's frame that hangs doesn't keep the page from being read. */
const FRAME_ANSWER = "2 seconds";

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
  const visit = Effect.fnUntraced(function* (session: Session) {
    const found: Frame[] = [];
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
    return found;
  });
  const own = yield* visit(undefined);
  const others = yield* Effect.forEach(
    [...state.frameSessions.values()],
    ({ session }) =>
      visit(session).pipe(
        Effect.timeout(FRAME_ANSWER),
        Effect.orElseSucceed((): Frame[] => []),
      ),
    { concurrency: "unbounded" },
  );
  return [...own, ...others.flat()];
});

const readIn = (state: Attached, frame: Frame, expression: string) =>
  send(
    state,
    "Runtime.evaluate",
    { expression, contextId: frame.contextId, returnByValue: true },
    frame.session,
  ).pipe(
    Effect.map(({ result, exceptionDetails }): string | undefined =>
      !exceptionDetails && typeof result?.value === "string" ? result.value : undefined,
    ),
  );

/** What each frame answers, under its name; a frame of another site that doesn't is left out. */
const readFrames = Effect.fnUntraced(function* (
  state: Attached,
  list: readonly Frame[],
  expression: (index: number) => string,
) {
  const answers = yield* Effect.forEach(
    list,
    (frame, index) => {
      const answer = readIn(state, frame, expression(index));
      return frame.session
        ? answer.pipe(
            Effect.timeout(FRAME_ANSWER),
            Effect.orElseSucceed(() => undefined),
          )
        : answer.pipe(
            Effect.catch((error) =>
              error.message === UNRESPONSIVE ? Effect.fail(error) : Effect.succeed(undefined),
            ),
          );
    },
    { concurrency: "unbounded" },
  );
  return answers.flatMap((answer, index) => {
    if (!answer) return [];
    if (index === 0) return [answer];
    const { url } = list[index]!;
    const name = extensionName(url);
    return [`\nframe ${name ? `[extension="${name}"] ` : ""}(${url})\n${answer}`];
  });
});

const extensionName = (url: string) => {
  const id = /^chrome-extension:\/\/([a-p]{32})\//.exec(url)?.[1];
  return id ? getBrowserSession().extensions.getExtension(id)?.name : undefined;
};

export function snapshotOf(page: AgentTab) {
  return Semaphore.withPermit(page.snapshots, takeSnapshot(page));
}

const titleOf = (contents: WebContents) =>
  `Tab ${contents.id}: ${contents.getTitle()} (${contents.getURL()})`;

/** Text as the page shows it, line by line, a part at a time: an element's by its ref, or every frame's. */
export function textOf(page: AgentTab, ref: unknown, offset: unknown) {
  return Semaphore.withPermit(page.snapshots, takeText(page, ref, offset));
}

const takeText = Effect.fnUntraced(function* (page: AgentTab, ref: unknown, offset: unknown = 0) {
  if (typeof offset !== "number" || !Number.isInteger(offset) || offset < 0)
    return yield* Effect.fail(new Error('"offset" is a number of characters.'));
  const state = yield* attach(page);
  const expression = `(${readText.toString()})(${JSON.stringify(ref ?? null)})`;
  const text =
    ref === undefined
      ? (yield* readFrames(state, yield* frames(state), () => expression)).join("\n")
      : yield* readIn(state, yield* frameOf(state, ref), expression);
  yield* active(page);
  if (text === undefined)
    return yield* Effect.fail(new Error(`Element ${String(ref)} is gone: take a new snapshot.`));
  let end = Math.min(offset + MAX_TEXT, text.length);
  if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--;
  const more = end < text.length ? `; go on with offset: ${end}` : "";
  const range = `Characters ${Math.min(offset, end)} to ${end} of ${text.length}${more}.`;
  return `${titleOf(page.contents)}\n${range}\n\n${text.slice(offset, end)}`;
});

const takeSnapshot = Effect.fnUntraced(function* (page: AgentTab): Effect.fn.Return<string, Error> {
  const { contents } = page;
  const state = yield* attach(page);
  state.frames = yield* frames(state);
  yield* active(page);
  const taken = ++snapshots;
  state.snapshot = taken;
  const parts = yield* readFrames(
    state,
    state.frames,
    (index) => `(${readFrame.toString()})(${JSON.stringify(`s${taken}f${index}`)})`,
  );
  yield* active(page);
  const text = [titleOf(contents), ...parts].join("\n");
  return text.length > MAX_SNAPSHOT
    ? `${text.slice(0, MAX_SNAPSHOT)}\n… (cut: the page is long; read it all with text: true)`
    : text;
});
