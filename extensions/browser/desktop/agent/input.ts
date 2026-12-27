import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import { evaluateInPage, send, type Attached, type Session } from "./session.ts";

const dimensionsSchema = S.Tuple([S.Finite, S.Finite]);
const readDimensions = S.decodeUnknownEffect(dimensionsSchema);
/** The frame of the last snapshot a ref is in. */
export const frameOf = Effect.fnUntraced(function* (state: Attached, ref: unknown) {
  const match = typeof ref === "string" ? /^s(\d+)f(\d+)e\d+$/.exec(ref) : null;
  if (match && Number(match[1]) !== state.snapshot) {
    return yield* Effect.fail(
      new Error(`Element ${String(ref)} is from an older snapshot: take a new one.`),
    );
  }
  const frame = match ? state.frames[Number(match[2])] : undefined;
  if (!frame)
    return yield* Effect.fail(new Error(`No element ${String(ref)}: take a new snapshot.`));
  return frame;
});

/** A ref's element as a remote object in its frame. */
const element = Effect.fnUntraced(function* (state: Attached, ref: unknown) {
  const frame = yield* frameOf(state, ref);
  const { result } = yield* send(
    state,
    "Runtime.evaluate",
    {
      expression: `globalThis.__otterRefs?.get(${JSON.stringify(ref)}) ?? null`,
      contextId: frame.contextId,
    },
    frame.session,
  ).pipe(Effect.orElseSucceed(() => ({ result: {} })));
  if (typeof result?.objectId !== "string" || !result.objectId)
    return yield* Effect.fail(new Error(`Element ${String(ref)} is gone: take a new snapshot.`));
  return { frame, objectId: result.objectId };
});

const centerOf = (quad: number[]) => ({
  x: (quad[0]! + quad[2]! + quad[4]! + quad[6]!) / 4,
  y: (quad[1]! + quad[3]! + quad[5]! + quad[7]!) / 4,
});

/** Where a frame's own viewport starts in the tab's, through the iframes it sits in across processes. */
const offsetOf = Effect.fnUntraced(function* (
  state: Attached,
  session: Session,
): Effect.fn.Return<{ x: number; y: number }, Error> {
  if (!session) return { x: 0, y: 0 };
  const entry = [...state.frameSessions].find(([, s]) => s.session === session);
  if (!entry) return { x: 0, y: 0 };
  const [frameId, { parent }] = entry;
  yield* send(state, "DOM.getDocument", { depth: 0 }, parent);
  const { backendNodeId } = yield* send(state, "DOM.getFrameOwner", { frameId }, parent);
  const { model } = yield* send(state, "DOM.getBoxModel", { backendNodeId }, parent);
  const above = yield* offsetOf(state, parent);
  return { x: above.x + model.content[0], y: above.y + model.content[1] };
});

const pointAt = Effect.fnUntraced(function* (state: Attached, ref: unknown) {
  const { frame, objectId } = yield* element(state, ref);
  yield* send(state, "DOM.getDocument", { depth: 0 }, frame.session);
  yield* send(state, "DOM.scrollIntoViewIfNeeded", { objectId }, frame.session).pipe(Effect.ignore);
  const { quads } = yield* send(state, "DOM.getContentQuads", { objectId }, frame.session);
  if (!quads?.length)
    return yield* Effect.fail(new Error(`Element ${String(ref)} isn't on screen.`));
  const local = centerOf(quads[0]);
  const offset = yield* offsetOf(state, frame.session);
  return { x: local.x + offset.x, y: local.y + offset.y };
});

export const click = Effect.fnUntraced(function* (
  state: Attached,
  args: Record<string, unknown>,
): Effect.fn.Return<void, Error> {
  const { x, y } =
    typeof args.x === "number" && typeof args.y === "number"
      ? { x: args.x, y: args.y }
      : yield* pointAt(state, args.ref);
  yield* send(state, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  for (const type of ["mousePressed", "mouseReleased"]) {
    yield* send(state, "Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
  }
});

const KEYS: Record<string, { code: string; keyCode: number; text?: string }> = {
  Enter: { code: "Enter", keyCode: 13, text: "\r" },
  Tab: { code: "Tab", keyCode: 9 },
  Escape: { code: "Escape", keyCode: 27 },
  Backspace: { code: "Backspace", keyCode: 8 },
  Delete: { code: "Delete", keyCode: 46 },
  ArrowDown: { code: "ArrowDown", keyCode: 40 },
  ArrowUp: { code: "ArrowUp", keyCode: 38 },
  ArrowLeft: { code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { code: "ArrowRight", keyCode: 39 },
  PageDown: { code: "PageDown", keyCode: 34 },
  PageUp: { code: "PageUp", keyCode: 33 },
  Home: { code: "Home", keyCode: 36 },
  End: { code: "End", keyCode: 35 },
  Space: { code: "Space", keyCode: 32, text: " " },
};

export const press = Effect.fnUntraced(function* (
  state: Attached,
  key: unknown,
): Effect.fn.Return<void, Error> {
  const spec = typeof key === "string" ? KEYS[key] : undefined;
  if (!spec)
    return yield* Effect.fail(
      new Error(`Unknown key: use one of ${Object.keys(KEYS).join(", ")}.`),
    );
  const name = key === "Space" ? " " : (key as string);
  const base = { key: name, code: spec.code, windowsVirtualKeyCode: spec.keyCode };
  yield* send(state, "Input.dispatchKeyEvent", {
    type: spec.text ? "keyDown" : "rawKeyDown",
    ...base,
    ...(spec.text ? { text: spec.text, unmodifiedText: spec.text } : {}),
  });
  yield* send(state, "Input.dispatchKeyEvent", { type: "keyUp", ...base });
});

export const type = Effect.fnUntraced(function* (
  state: Attached,
  args: Record<string, unknown>,
): Effect.fn.Return<void, Error> {
  if (args.ref !== undefined) {
    yield* click(state, { ref: args.ref });
    const { frame, objectId } = yield* element(state, args.ref);
    if (args.replace !== false) {
      yield* send(
        state,
        "Runtime.callFunctionOn",
        {
          objectId,
          functionDeclaration:
            "function () { if ('select' in this) this.select(); else document.getSelection()?.selectAllChildren(this); }",
        },
        frame.session,
      );
    }
  }
  if (typeof args.text !== "string") return yield* Effect.fail(new Error('"text" is required.'));
  yield* send(state, "Input.insertText", { text: args.text });
  if (args.submit === true) yield* press(state, "Enter");
});

export const scroll = Effect.fnUntraced(function* (
  state: Attached,
  args: Record<string, unknown>,
): Effect.fn.Return<void, Error> {
  const dimensions = yield* evaluateInPage(state, "[innerWidth, innerHeight]");
  const [width, height] = yield* readDimensions(dimensions);
  const down = args.direction !== "up";
  yield* send(state, "Input.dispatchMouseEvent", {
    type: "mouseWheel",
    x: width / 2,
    y: height / 2,
    deltaX: 0,
    deltaY: (down ? 1 : -1) * height * 0.8,
  });
});
