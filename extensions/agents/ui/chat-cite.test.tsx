// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { CitationCommentEditor } from "./chat-cite";

const onSave = vi.fn();
const onCancel = vi.fn();

beforeEach(() => {
  // jsdom focuses hidden fields; browsers don't.
  const focus = HTMLElement.prototype.focus;
  vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (
    this: HTMLElement,
    options,
  ) {
    if (getComputedStyle(this).visibility !== "hidden") focus.call(this, options);
  });
  const range = document.createRange();
  range.getClientRects = () => Object.assign([new DOMRect(0, 0, 10, 10)], { item: () => null });
  render(
    <CitationCommentEditor
      citation={{ id: "cite", text: "Quoted" }}
      anchor={new DOMRect()}
      side="below"
      range={range}
      onSave={onSave}
      onCancel={onCancel}
    />,
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const comment = () => screen.getByRole("textbox", { name: "Comment on the cited text" });

it("takes focus once it's placed, and not again when the window resizes", () => {
  expect(document.activeElement).toBe(comment());
  const cancel = screen.getByRole("button", { name: "Cancel" });
  cancel.focus();
  act(() => void window.dispatchEvent(new Event("resize")));
  expect(document.activeElement).toBe(cancel);
});

it("saves what's typed and cancels on Escape", () => {
  fireEvent.change(comment(), { target: { value: "My note" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(onSave).toHaveBeenCalledExactlyOnceWith("My note");
  fireEvent.keyDown(comment(), { key: "Escape" });
  expect(onCancel).toHaveBeenCalledOnce();
});
