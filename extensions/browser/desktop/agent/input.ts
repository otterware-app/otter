import { send, type Attached, type Session } from "./session.ts";

/** A ref's element as a remote object in its frame. */
async function element(state: Attached, ref: unknown) {
  const match = typeof ref === "string" ? /^s(\d+)f(\d+)e\d+$/.exec(ref) : null;
  if (match && Number(match[1]) !== state.snapshot) {
    throw new Error(`Element ${String(ref)} is from an older snapshot: take a new one.`);
  }
  const frame = match ? state.frames[Number(match[2])] : undefined;
  if (!frame) throw new Error(`No element ${String(ref)}: take a new snapshot.`);
  const { result } = await send(
    state,
    "Runtime.evaluate",
    {
      expression: `globalThis.__otterRefs?.get(${JSON.stringify(ref)}) ?? null`,
      contextId: frame.contextId,
    },
    frame.session,
  ).catch(() => ({ result: {} }));
  if (!result?.objectId) throw new Error(`Element ${String(ref)} is gone: take a new snapshot.`);
  return { frame, objectId: result.objectId as string };
}

const centerOf = (quad: number[]) => ({
  x: (quad[0]! + quad[2]! + quad[4]! + quad[6]!) / 4,
  y: (quad[1]! + quad[3]! + quad[5]! + quad[7]!) / 4,
});

/** Where a frame's own viewport starts in the tab's, through the iframes it sits in across processes. */
async function offsetOf(state: Attached, session: Session): Promise<{ x: number; y: number }> {
  if (!session) return { x: 0, y: 0 };
  const entry = [...state.frameSessions].find(([, s]) => s.session === session);
  if (!entry) return { x: 0, y: 0 };
  const [frameId, { parent }] = entry;
  await send(state, "DOM.getDocument", { depth: 0 }, parent);
  const { backendNodeId } = await send(state, "DOM.getFrameOwner", { frameId }, parent);
  const { model } = await send(state, "DOM.getBoxModel", { backendNodeId }, parent);
  const above = await offsetOf(state, parent);
  return { x: above.x + model.content[0], y: above.y + model.content[1] };
}

async function pointAt(state: Attached, ref: unknown) {
  const { frame, objectId } = await element(state, ref);
  await send(state, "DOM.getDocument", { depth: 0 }, frame.session);
  await send(state, "DOM.scrollIntoViewIfNeeded", { objectId }, frame.session).catch(() => {});
  const { quads } = await send(state, "DOM.getContentQuads", { objectId }, frame.session);
  if (!quads?.length) throw new Error(`Element ${String(ref)} isn't on screen.`);
  const local = centerOf(quads[0]);
  const offset = await offsetOf(state, frame.session);
  return { x: local.x + offset.x, y: local.y + offset.y };
}

export async function click(state: Attached, args: Record<string, unknown>): Promise<void> {
  const { x, y } =
    typeof args.x === "number" && typeof args.y === "number"
      ? { x: args.x, y: args.y }
      : await pointAt(state, args.ref);
  await send(state, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  for (const type of ["mousePressed", "mouseReleased"]) {
    await send(state, "Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
  }
}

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

export async function press(state: Attached, key: unknown): Promise<void> {
  const spec = typeof key === "string" ? KEYS[key] : undefined;
  if (!spec) throw new Error(`Unknown key: use one of ${Object.keys(KEYS).join(", ")}.`);
  const name = key === "Space" ? " " : (key as string);
  const base = { key: name, code: spec.code, windowsVirtualKeyCode: spec.keyCode };
  await send(state, "Input.dispatchKeyEvent", {
    type: spec.text ? "keyDown" : "rawKeyDown",
    ...base,
    ...(spec.text ? { text: spec.text, unmodifiedText: spec.text } : {}),
  });
  await send(state, "Input.dispatchKeyEvent", { type: "keyUp", ...base });
}

export async function type(state: Attached, args: Record<string, unknown>): Promise<void> {
  if (args.ref !== undefined) {
    await click(state, { ref: args.ref });
    const { frame, objectId } = await element(state, args.ref);
    if (args.replace !== false) {
      await send(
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
  if (typeof args.text !== "string") throw new Error('"text" is required.');
  await send(state, "Input.insertText", { text: args.text });
  if (args.submit === true) await press(state, "Enter");
}

export async function scroll(state: Attached, args: Record<string, unknown>): Promise<void> {
  const [width, height] = (await state.contents.executeJavaScript(
    "[innerWidth, innerHeight]",
  )) as number[];
  const down = args.direction !== "up";
  await send(state, "Input.dispatchMouseEvent", {
    type: "mouseWheel",
    x: width! / 2,
    y: height! / 2,
    deltaX: 0,
    deltaY: (down ? 1 : -1) * height! * 0.8,
  });
}
