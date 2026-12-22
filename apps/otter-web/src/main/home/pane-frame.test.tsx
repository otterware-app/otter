// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { CompanionPane, MailFrame, PaneFrame } from "./pane-frame";
import { mailPaneLayout } from "./layout";
import { PaneResizer, useHomePanes } from "./panes";
import { useStoredWidth } from "./use-pane-width";

vi.mock("../theme/interface-settings", () => ({ useMailLayout: () => "auto" }));

const animation = { active: true, durationMs: 150 };
const onDrag = vi.fn();

function Panel({ visible }: { visible: boolean }) {
  const pane = useStoredWidth("agent", onDrag);
  return (
    <CompanionPane kind="panel" pane={pane} animation={animation} visible={visible}>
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
      {visible ? <PaneResizer pane={pane} /> : null}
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

it("remembers each panel’s width across switches and reloads, sizing the split to the visible one", () => {
  vi.stubGlobal("innerWidth", 1600);
  function Workspace({ panel }: { panel: "calendar" | "agent" }) {
    const panes = useHomePanes({ sidebarOpen: true, panel, browserVisible: true, ownsMain: false });
    return (
      <CompanionPane kind="panel" pane={panes[panel]} animation={animation} visible>
        <output>{panes.canSplit ? panes.browser.width : "tabs"}</output>
      </CompanionPane>
    );
  }
  const { container, rerender, unmount, getByRole } = render(<Workspace panel="calendar" />);
  const resize = (change: number) => {
    pointer(handleFor(container), "pointerdown", 500);
    pointer(window, "pointermove", 500 - change);
    pointer(window, "pointerup", 500 - change);
  };
  resize(40);
  expect(getByRole("status").textContent).toBe("502");
  rerender(<Workspace panel="agent" />);
  expect(getByRole("status").textContent).toBe("472");
  pointer(handleFor(container), "pointerdown", 500);
  pointer(window, "pointermove", 380);
  act(() => vi.advanceTimersByTime(16));
  expect(getByRole("status").textContent).toBe("tabs");
  pointer(window, "pointerup", 380);
  expect(getByRole("status").textContent).toBe("tabs");
  rerender(<Workspace panel="calendar" />);
  expect(getByRole("status").textContent).toBe("502");
  expect(localStorage.getItem("gmail:pane:calendar")).toBe("300");
  expect(localStorage.getItem("gmail:pane:agent")).toBe("480");
  unmount();
  const restored = render(<Workspace panel="agent" />);
  expect(restored.getByRole("status").parentElement?.style.width).toBe("480px");
  restored.rerender(<Workspace panel="calendar" />);
  expect(restored.getByRole("status").parentElement?.style.width).toBe("300px");
});

it("paints the browser beside a panel as it's dragged, until there's no room to split", () => {
  vi.stubGlobal("innerWidth", 1600);
  function Workspace({ browserVisible }: { browserVisible: boolean }) {
    const { agent, canSplit, browser } = useHomePanes({
      sidebarOpen: true,
      panel: "agent",
      browserVisible,
      ownsMain: false,
    });
    const { frameRef, paneRef, width } = browser;
    return (
      <>
        <PaneResizer pane={agent} />
        <div data-testid="frame" ref={frameRef}>
          <div ref={paneRef} />
        </div>
        <output>{canSplit ? width : "tabs"}</output>
      </>
    );
  }
  const { container, getByTestId, getByRole, rerender } = render(<Workspace browserVisible />);
  const frame = getByTestId("frame");
  const page = frame.firstElementChild as HTMLElement;
  const painted = () => [frame.style.width, page.style.width, frame.style.transitionProperty];
  const dragTo = (x: number) => {
    pointer(window, "pointermove", x);
    act(() => vi.advanceTimersByTime(16));
  };
  expect(getByRole("status").textContent).toBe("472");
  pointer(handleFor(container), "pointerdown", 500);
  dragTo(520);
  expect(painted()).toEqual(["482px", "482px", "none"]);
  expect(getByRole("status").textContent).toBe("472");
  dragTo(480);
  expect(painted()).toEqual(["462px", "462px", "none"]);
  dragTo(380);
  expect(painted()).toEqual(["462px", "462px", "none"]);
  expect(getByRole("status").textContent).toBe("tabs");
  dragTo(500);
  expect(getByRole("status").textContent).toBe("472");
  dragTo(510);
  pointer(window, "pointerup", 510);
  expect(painted()).toEqual(["472px", "472px", ""]);
  expect(getByRole("status").textContent).toBe("477");
  rerender(<Workspace browserVisible={false} />);
  frame.style.width = page.style.width = "";
  pointer(handleFor(container), "pointerdown", 500);
  dragTo(480);
  pointer(window, "pointerup", 480);
  expect(painted()).toEqual(["", "", ""]);
});

it("reclaims the rail and its gap without losing a narrow saved sidebar", () => {
  vi.stubGlobal("innerWidth", 1174);
  localStorage.setItem("gmail:pane:sidebar", "180");
  const { result, rerender } = renderHook(
    (menu: boolean) =>
      useHomePanes({
        sidebarOpen: true,
        panel: null,
        browserVisible: false,
        ownsMain: false,
        rail: menu ? 0 : 40,
        leftWindowControls: true,
      }),
    { initialProps: true },
  );
  expect(result.current.sidebar.width).toBe(226);
  expect(result.current.mailLayout).toBe("split");
  rerender(false);
  expect(result.current.sidebar.width).toBe(180);
  expect(result.current.mailLayout).toBe("full");
  expect(localStorage.getItem("gmail:pane:sidebar")).toBe("180");
});

it.each([
  { namedMenu: false, minWidth: 384 },
  { namedMenu: true, minWidth: 468 },
])(
  "keeps list controls clear with the sidebar closed (named menu: $namedMenu)",
  ({ namedMenu, minWidth }) => {
    localStorage.setItem("gmail:pane:list", "280");
    const { result, rerender } = renderHook(
      (sidebarOpen: boolean) =>
        useHomePanes({
          sidebarOpen,
          panel: null,
          browserVisible: false,
          ownsMain: false,
          rail: 0,
          leftWindowControls: true,
          namedMenu,
        }),
      { initialProps: false },
    );
    expect(result.current.list.width).toBe(minWidth);
    rerender(true);
    expect(result.current.list.width).toBe(280);
    expect(result.current.sidebar.width).toBe(240);
  },
);

it("returns to the same split after a narrow window without saving temporary widths", () => {
  const size = (width: number) => {
    vi.stubGlobal("innerWidth", width);
    fireEvent(window, new Event("resize"));
  };
  size(1600);
  const { result } = renderHook(() =>
    useHomePanes({
      sidebarOpen: true,
      panel: "agent",
      browserVisible: true,
      ownsMain: false,
    }),
  );
  expect(result.current.canSplit).toBe(true);
  expect(result.current.browser.width).toBe(472);
  size(1120);
  expect(result.current.canSplit).toBe(false);
  expect(result.current.sidebarFits).toBe(true);
  size(800);
  expect(result.current.sidebarFits).toBe(false);
  size(1600);
  expect(result.current.sidebarFits).toBe(true);
  expect(result.current.canSplit).toBe(true);
  expect(result.current.browser.width).toBe(472);
  expect(localStorage.getItem("gmail:pane:browser")).toBeNull();
});

it("makes a closing panel inert immediately and keeps its input through a reversed transition", () => {
  const { container, rerender, getByRole, queryByRole } = render(<Panel visible />);
  const input = getByRole("textbox") as HTMLInputElement;
  fireEvent.change(input, { target: { value: "still editing" } });
  rerender(<Panel visible={false} />);
  expect(input.closest("[inert]")).toBeTruthy();
  expect(container.querySelector(".cursor-col-resize")).toBeNull();
  act(() => vi.advanceTimersByTime(75));
  rerender(<Panel visible />);
  act(() => vi.advanceTimersByTime(150));
  expect(getByRole("textbox")).toBe(input);
  expect(input.value).toBe("still editing");
  expect(input.closest("[inert]")).toBeNull();
  rerender(<Panel visible={false} />);
  act(() => vi.advanceTimersByTime(150));
  expect(queryByRole("textbox")).toBeNull();
});

it("follows fractional pointer positions on each frame and saves only on release", () => {
  localStorage.setItem("gmail:pane:agent", "360.174529");
  const { container, getByRole } = render(<Panel visible />);
  const handle = handleFor(container);
  const pane = getByRole("textbox").parentElement!;
  pointer(handle, "pointerdown", 500);
  for (const x of [498.83203125, 490.66796875, 469.1484375]) {
    pointer(window, "pointermove", x);
    act(() => vi.advanceTimersByTime(16));
    const width = `${Math.round(860 - x)}px`;
    expect(pane.style.width).toBe(width);
    expect(pane.parentElement?.style.width).toBe(width);
  }
  expect(localStorage.getItem("gmail:pane:agent")).toBe("360.174529");
  pointer(window, "pointerup", 469.1484375);
  expect(localStorage.getItem("gmail:pane:agent")).toBe("391");
});

it("keeps a wider preference when dragging back to the window limit", () => {
  localStorage.setItem("gmail:pane:agent", "530");
  function LimitedPanel() {
    const pane = useStoredWidth("agent", onDrag, { room: 400 });
    return (
      <CompanionPane kind="panel" pane={pane} animation={animation} visible>
        <input />
      </CompanionPane>
    );
  }
  const { container, getByRole } = render(<LimitedPanel />);
  const pane = getByRole("textbox").parentElement!;
  pointer(handleFor(container), "pointerdown", 500);
  pointer(window, "pointermove", 535);
  act(() => vi.advanceTimersByTime(16));
  expect(pane.style.width).toBe("365px");
  pointer(window, "pointermove", 490);
  pointer(window, "pointerup", 490);
  expect(pane.style.width).toBe("400px");
  expect(localStorage.getItem("gmail:pane:agent")).toBe("530");
});

it("commits the final clamped width on outside release, ignoring other pointers", () => {
  const { container } = render(<Panel visible />);
  const handle = handleFor(container);
  pointer(handle, "pointerdown", 500);
  pointer(window, "pointermove", 450);
  pointer(window, "pointerup", 300, 2);
  act(() => vi.advanceTimersByTime(16));
  expect(onDrag).toHaveBeenLastCalledWith("agent", 410);
  pointer(window, "pointermove", 1);
  pointer(window, "pointerup", 1);
  expect(onDrag).toHaveBeenLastCalledWith("agent", null);
  expect(localStorage.getItem("gmail:pane:agent")).toBe("640");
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
  const { container, unmount } = render(<Panel visible />);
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
  expect(document.documentElement.hasAttribute("data-pane-resizing")).toBe(true);
  pointer(window, "pointermove", 0);
  rerender(<Sidebar visible={false} />);
  expect(sidebar.parentElement?.style.width).toBe("0px");
  expect(document.documentElement.hasAttribute("data-pane-resizing")).toBe(false);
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
