// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { CompanionPane, MailFrame, PaneFrame } from "./pane-frame";
import { mailPaneLayout } from "./layout";
import { PaneResizer } from "./panes";
import { useStoredWidth } from "./use-pane-width";

vi.mock("../theme/interface-settings", () => ({ useMailLayout: () => "auto" }));

const animation = { active: true, durationMs: 150 };
const onDrag = vi.fn();

function Calendar({ visible }: { visible: boolean }) {
  const pane = useStoredWidth("calendar", onDrag);
  return (
    <CompanionPane kind="calendar" pane={pane} animation={animation} visible={visible}>
      <input defaultValue="initial" />
    </CompanionPane>
  );
}

function Sidebar({ visible }: { visible: boolean }) {
  const pane = useStoredWidth("sidebar", onDrag);
  return (
    <>
      <PaneFrame kind="sidebar" pane={pane} visible={visible}>
        Sidebar
      </PaneFrame>
      {visible ? <PaneResizer onPointerDown={pane.start} /> : null}
    </>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) =>
    window.setTimeout(() => fn(0), 16),
  );
  vi.stubGlobal("cancelAnimationFrame", (id: number) => window.clearTimeout(id));
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.clearAllMocks();
});

function pointer(node: Element | Window, type: string, x: number, id = 1) {
  const event = new MouseEvent(type, { bubbles: true, clientX: x, button: 0, buttons: 1 });
  Object.defineProperty(event, "pointerId", { value: id });
  fireEvent(node, event);
}

function handleFor(container: HTMLElement) {
  const handle = container.querySelector<HTMLElement>(".cursor-col-resize")!;
  handle.setPointerCapture = vi.fn();
  handle.hasPointerCapture = () => true;
  handle.releasePointerCapture = vi.fn();
  return handle;
}

it("makes a closing panel inert immediately and keeps its input through a reversed transition", () => {
  const { container, rerender, getByRole, queryByRole } = render(<Calendar visible />);
  const input = getByRole("textbox") as HTMLInputElement;
  fireEvent.change(input, { target: { value: "still editing" } });
  rerender(<Calendar visible={false} />);
  expect(input.closest("[inert]")).toBeTruthy();
  expect(container.querySelector(".cursor-col-resize")).toBeNull();
  act(() => vi.advanceTimersByTime(75));
  rerender(<Calendar visible />);
  act(() => vi.advanceTimersByTime(150));
  expect(getByRole("textbox")).toBe(input);
  expect(input.value).toBe("still editing");
  expect(input.closest("[inert]")).toBeNull();
  rerender(<Calendar visible={false} />);
  act(() => vi.advanceTimersByTime(150));
  expect(queryByRole("textbox")).toBeNull();
});

it("commits the final clamped width on outside release, ignoring other pointers", () => {
  const { container } = render(<Calendar visible />);
  const handle = handleFor(container);
  pointer(handle, "pointerdown", 500);
  pointer(window, "pointermove", 450);
  pointer(window, "pointerup", 300, 2);
  act(() => vi.advanceTimersByTime(16));
  expect(onDrag).toHaveBeenLastCalledWith("calendar", 310);
  pointer(window, "pointermove", 1);
  pointer(window, "pointerup", 1);
  expect(onDrag).toHaveBeenLastCalledWith("calendar", null);
  expect(localStorage.getItem("gmail:pane:calendar")).toBe("480");
  expect(handle.releasePointerCapture).toHaveBeenCalledOnce();
  expect(document.body.querySelector(":scope > .cursor-col-resize")).toBeNull();
  act(() => vi.advanceTimersByTime(0));
  expect(vi.getTimerCount()).toBe(0);
});

it("cannot resize a just-hidden sidebar or leave the drag layer over the app", () => {
  const { container, rerender, unmount } = render(<Sidebar visible />);
  const handle = handleFor(container);
  pointer(handle, "pointerdown", 0);
  pointer(window, "pointermove", 25);
  rerender(<Sidebar visible={false} />);
  expect(handle.releasePointerCapture).toHaveBeenCalledOnce();
  expect(document.body.querySelector(":scope > .cursor-col-resize")).toBeNull();
  pointer(window, "pointermove", 130);
  act(() => vi.advanceTimersByTime(20));
  const frame = container.firstElementChild as HTMLElement;
  expect(frame.style.width).toBe("0px");
  expect(frame.style.transitionProperty).toBe("");
  rerender(<Sidebar visible />);
  expect(frame.style.width).toBe("265px");
  expect(document.documentElement.style.getPropertyValue("--workspace-sidebar-width")).toBe(
    "265px",
  );
  unmount();
  expect(document.documentElement.style.getPropertyValue("--workspace-sidebar-width")).toBe("");
});

it("cleans up an interrupted resize on unmount and skips a pointer that already ended", () => {
  const { container, unmount } = render(<Calendar visible />);
  const handle = handleFor(container);
  handle.setPointerCapture = () => {
    throw new Error("pointer already released");
  };
  pointer(handle, "pointerdown", 0);
  expect(document.body.querySelector(":scope > .cursor-col-resize")).toBeNull();
  handle.setPointerCapture = vi.fn();
  pointer(handle, "pointerdown", 0);
  pointer(window, "pointermove", 100);
  unmount();
  act(() => vi.advanceTimersByTime(20));
  expect(onDrag).not.toHaveBeenCalled();
  expect(handle.releasePointerCapture).toHaveBeenCalledOnce();
  expect(document.body.querySelector(":scope > .cursor-col-resize")).toBeNull();
});

it("clears the last drag frame if the sidebar hides just as the pointer returns to its starting point", () => {
  const { container, rerender } = render(<Sidebar visible />);
  const handle = handleFor(container);
  const sidebar = container.querySelector<HTMLElement>("[data-app-sidebar]")!;
  pointer(handle, "pointerdown", 0);
  pointer(window, "pointermove", 40);
  act(() => vi.advanceTimersByTime(16));
  expect(sidebar.style.width).toBe("280px");
  pointer(window, "pointermove", 0);
  rerender(<Sidebar visible={false} />);
  expect(sidebar.parentElement?.style.width).toBe("0px");
  expect(sidebar.style.width).toBe("240px");
  expect(document.documentElement.style.getPropertyValue("--workspace-sidebar-width")).toBe(
    "240px",
  );
  rerender(<Sidebar visible />);
  expect(sidebar.parentElement?.style.width).toBe("240px");
});

function Mail({
  fullInbox,
  reading,
  composing = false,
}: {
  fullInbox: boolean;
  reading: boolean;
  composing?: boolean;
}) {
  const pane = useStoredWidth("list", onDrag);
  const layout = mailPaneLayout({ fullInbox, reading, composing, hasList: true, settings: false });
  return (
    <MailFrame pane={pane} layout={layout} fullInbox={fullInbox} list={<input aria-label="List" />}>
      <input aria-label="Reader" />
    </MailFrame>
  );
}

it("preserves the mounted list and reader when switching layouts and removes hidden resize handles", () => {
  const { container, rerender, getByLabelText } = render(<Mail fullInbox={false} reading />);
  const list = getByLabelText("List");
  const reader = getByLabelText("Reader");
  expect(list.closest("[inert]")).toBeNull();
  expect(container.querySelector(".cursor-col-resize")).toBeTruthy();
  fireEvent.change(list, { target: { value: "selected" } });
  rerender(<Mail fullInbox reading />);
  expect(getByLabelText("Reader")).toBe(reader);
  expect(getByLabelText("List")).toBe(list);
  expect(list.closest("[inert]")).toBeTruthy();
  expect(container.querySelector(".cursor-col-resize")).toBeNull();
  rerender(<Mail fullInbox reading={false} />);
  expect(reader.closest("[inert]")).toBeTruthy();
  expect(list.closest("[inert]")).toBeNull();
  expect((list as HTMLInputElement).value).toBe("selected");
  rerender(<Mail fullInbox={false} reading={false} composing />);
  expect(container.querySelector(".cursor-col-resize")).toBeNull();
  expect(list.closest("[inert]")).toBeTruthy();
  expect(getByLabelText("List")).toBe(list);
});
