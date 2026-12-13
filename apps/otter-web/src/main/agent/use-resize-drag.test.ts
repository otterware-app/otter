import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { beginResize } from "./use-resize-drag";

function resizeSession() {
  const events = new EventTarget();
  const cover = { style: { cursor: "" }, remove: vi.fn() };
  const append = vi.fn();
  vi.stubGlobal("window", events);
  vi.stubGlobal("document", { createElement: () => cover, body: { append } });
  const resize = vi.fn();
  const commit = vi.fn();
  const dispose = beginResize(
    { pointerId: 1, clientX: 10, clientY: 20 },
    "col-resize",
    resize,
    commit,
  );
  const emit = (type: string, pointerId = 1, buttons = 1) =>
    events.dispatchEvent(
      Object.assign(new Event(type), { pointerId, clientX: 43, clientY: 4, buttons }),
    );
  return { resize, commit, cover, append, dispose, emit };
}

afterEach(() => vi.unstubAllGlobals());

describe("chat panel resizing", () => {
  it("only follows the original pointer and commits once when release is interrupted", () => {
    const { resize, commit, cover, append, emit } = resizeSession();
    expect(append).toHaveBeenCalledWith(cover);
    expect(cover.style.cursor).toBe("col-resize");
    emit("pointermove", 2);
    emit("pointerup", 2);
    expect(resize).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
    emit("pointermove");
    expect(resize).toHaveBeenCalledWith(33, -16);
    emit("pointercancel");
    emit("pointerup");
    emit("blur");
    emit("pointermove");
    expect(commit).toHaveBeenCalledTimes(1);
    expect(cover.remove).toHaveBeenCalledTimes(1);
    expect(resize).toHaveBeenCalledTimes(1);
  });

  it("releases the cover on window blur or when the primary button is no longer down", () => {
    for (const end of ["blur", "pointermove", "pointerup"]) {
      const { resize, commit, cover, emit } = resizeSession();
      emit(end, 1, 0);
      emit("pointermove");
      expect(cover.remove).toHaveBeenCalledTimes(1);
      expect(commit).toHaveBeenCalledTimes(1);
      expect(resize).not.toHaveBeenCalled();
    }
  });

  it("drops the overlay and all handlers when a chat closes mid-drag", () => {
    const { resize, commit, cover, dispose, emit } = resizeSession();
    dispose();
    emit("pointermove");
    emit("pointerup");
    emit("blur");
    expect(cover.remove).toHaveBeenCalledTimes(1);
    expect(commit).not.toHaveBeenCalled();
    expect(resize).not.toHaveBeenCalled();
  });
});
