import {
  awaitBrowserRelease,
  browserReleaseKey,
  chooseBrowserFiles,
  createBrowserViewController,
  followBrowser,
  holdBrowser,
  screencastFrame,
  screencastPage,
  trackBrowserRelease,
  type BrowserEvent,
  type BrowserTab,
  type BrowserViewStatus,
  type PageDialog,
} from "@otter/client/agents/agent-browser";
import type { ProviderKind } from "@otter/client/agents/api";
import { useLatest } from "@otter/client/use-latest";
import { showNotice } from "@otter/mobile/notices";
import * as Clipboard from "expo-clipboard";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

import type {
  BrowserPageHandle,
  BrowserPointer,
  BrowserTyping,
  BrowserWheel,
} from "./browser-page.tsx";

const DEMO_TAB = { targetId: "demo" };
const DEMO_PAGE = "https://otterware.app/mail/changelog";
const detail = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message : fallback;

function controlInput(hold: ReturnType<typeof holdBrowser>, lost: (error: unknown) => void) {
  let pending: BrowserWheel | null = null;
  let batch: Record<string, unknown>[] = [];
  let frame: number | null = null;
  let sending = false;
  let stopped = false;
  let seq = 0;

  function collectWheel() {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    if (pending) batch.push({ ...pending, modifiers: 0 });
    pending = null;
  }

  function flush() {
    if (stopped || sending || batch.length === 0) return;
    const next = batch;
    batch = [];
    sending = true;
    void hold.send(++seq, next).then(() => {
      sending = false;
      flush();
    }, lost);
  }

  return {
    send(events: Record<string, unknown>[]) {
      collectWheel();
      batch.push(...events);
      flush();
    },
    wheel(event: BrowserWheel) {
      pending = {
        ...event,
        deltaX: event.deltaX + (pending?.deltaX ?? 0),
        deltaY: event.deltaY + (pending?.deltaY ?? 0),
      };
      frame ??= requestAnimationFrame(() => {
        collectWheel();
        flush();
      });
    },
    release() {
      stopped = true;
      if (frame !== null) cancelAnimationFrame(frame);
      return hold.release();
    },
  };
}

export function useBrowserSession(
  provider: ProviderKind | null,
  sessionId: string | null | undefined,
  activity: number,
  browsing: boolean,
  active: boolean,
  demo: boolean,
  canvas: RefObject<BrowserPageHandle | null>,
) {
  const [tab, setTab] = useState<BrowserTab | null>(null);
  const current = useRef<BrowserTab | null>(null);
  const [status, setStatus] = useState<BrowserViewStatus>("connecting");
  const [problem, setProblem] = useState("");
  const [page, setPage] = useState<string>();
  const [pointer, setPointer] = useState<BrowserPointer | null>(null);
  const [typing, setTyping] = useState<BrowserTyping | null>(null);
  const [field, setField] = useState(false);
  const [dialog, setDialog] = useState<PageDialog | null>(null);
  const [chooser, setChooser] = useState<boolean | null>(null);
  const [control, setControl] = useState<"taking" | "held" | null>(null);
  const held = useRef<{
    provider: ProviderKind;
    target: BrowserTab;
    input: ReturnType<typeof controlInput>;
  } | null>(null);
  const controlGen = useRef(0);
  const controller = useRef<ReturnType<typeof createBrowserViewController> | null>(null);
  const activeRef = useLatest(active);
  const browsingRef = useLatest(browsing);
  const activityRef = useLatest(activity);

  const releaseHeld = useCallback(() => {
    controlGen.current += 1;
    const entry = held.current;
    held.current = null;
    if (entry) {
      trackBrowserRelease(browserReleaseKey(entry.provider, entry.target), entry.input.release());
    }
  }, []);

  useEffect(() => {
    const show = (next: BrowserTab | null) => {
      if (
        current.current?.targetId === next?.targetId &&
        current.current?.profile === next?.profile
      )
        return;
      current.current = next;
      setTab(next);
      setPointer(null);
      setTyping(null);
      setDialog(null);
      setField(false);
      setChooser(null);
      setControl(null);
      releaseHeld();
    };

    const onEvent = (event: BrowserEvent) => {
      const seen = Date.now();
      switch (event.type) {
        case "pointer":
          setPointer((p) => ({
            x: event.x,
            y: event.y,
            clicks: (p?.clicks ?? 0) + Number(event.click),
            seen,
          }));
          break;
        case "typing":
          setTyping({ x: event.x, y: event.y, width: event.width, height: event.height, seen });
          break;
        case "field":
          setField(event.editable);
          break;
        case "dialog":
          setDialog(event.dialog);
          break;
        case "dialogClosed":
          setDialog(null);
          break;
        case "clipboard":
          if (held.current) void Clipboard.setStringAsync(event.text).catch(() => {});
          break;
        case "fileChooser":
          if (held.current) setChooser(event.multiple);
          break;
      }
    };

    if (demo || !provider || !sessionId) {
      current.current = null;
      return;
    }

    const next = createBrowserViewController({
      provider,
      sessionId,
      active: activeRef.current,
      browsing: browsingRef.current,
      activity: activityRef.current,
      size: () => ({ width: 2000, height: 2000 }),
      onState(state) {
        show(state.tab);
        setStatus(state.status);
        setProblem(state.problem);
        setPage(state.page);
      },
      openStream(view, handlers) {
        const opened = new WebSocket(view.url.replace(/^http/i, "ws"));
        opened.binaryType = "arraybuffer";
        const target = { targetId: view.targetId, profile: view.profile };
        const unfollow = followBrowser(provider, target, { onEvent, onDialog: setDialog });
        let closed = false;
        let size: { cssWidth: number; cssHeight: number } | null = null;
        let decoding = false;
        let shown = false;
        let waiting: Uint8Array<ArrayBuffer> | null = null;

        const draw = async () => {
          decoding = true;
          try {
            while (waiting) {
              if (closed) return;
              const jpeg = waiting;
              waiting = null;
              const rendered = await canvas.current?.drawFrame(
                jpeg,
                size?.cssWidth ?? 0,
                size?.cssHeight ?? 0,
              );
              if (rendered && !closed && !shown) {
                shown = true;
                handlers.onLive();
              }
            }
          } catch (error) {
            if (closed || !canvas.current) return;
            closed = true;
            opened.close();
            unfollow();
            handlers.onFailed(detail(error, "Couldn't display the browser page."));
          } finally {
            decoding = false;
          }
        };

        opened.addEventListener("message", ({ data }) => {
          if (closed) return;
          if (typeof data === "string") {
            try {
              const url = screencastPage(data);
              if (url) handlers.onPage(url);
            } catch {
              // The next valid message can still be shown.
            }
          } else if (data instanceof ArrayBuffer) {
            const frame = screencastFrame(data);
            if (!frame) return;
            size = frame.size ?? size;
            waiting = frame.jpeg;
            if (!decoding) void draw();
          }
        });
        opened.addEventListener("close", ({ code }) => {
          if (closed) return;
          closed = true;
          unfollow();
          handlers.onClosed(code);
        });
        return () => {
          closed = true;
          opened.close();
          unfollow();
        };
      },
    });
    controller.current = next;

    return () => {
      controller.current = null;
      next.dispose();
      current.current = null;
      releaseHeld();
    };
  }, [activeRef, activityRef, browsingRef, canvas, demo, provider, releaseHeld, sessionId]);

  useEffect(() => {
    controller.current?.update({ active, browsing, activity });
  }, [active, browsing, activity]);

  function release() {
    releaseHeld();
    setControl(null);
    setChooser(null);
  }

  async function take() {
    if (demo) {
      if (active && !control) setControl("held");
      return;
    }
    const target = current.current;
    if (!target || control || !provider) return;
    const gen = ++controlGen.current;
    setControl("taking");
    await awaitBrowserRelease(browserReleaseKey(provider, target));
    if (
      controlGen.current !== gen ||
      current.current?.targetId !== target.targetId ||
      current.current?.profile !== target.profile ||
      held.current
    ) {
      if (controlGen.current === gen) setControl(null);
      return;
    }
    const lost = (error: unknown) => {
      if (held.current?.input !== input) return;
      release();
      showNotice({
        tone: "error",
        title: "Lost control of the browser",
        body: detail(error, "The browser is no longer under your control."),
      });
    };
    const hold = holdBrowser(provider, target, lost);
    const input = controlInput(hold, lost);
    held.current = { provider, target, input };
    await hold.ready.catch(() => {});
    if (held.current?.input === input) setControl("held");
  }

  const hasSource = Boolean(provider && sessionId);
  const shownTab = demo ? (active ? DEMO_TAB : null) : hasSource ? tab : null;
  const shownStatus: BrowserViewStatus = demo
    ? active
      ? "live"
      : "connecting"
    : hasSource
      ? status
      : "closed";
  const shownProblem = demo || !hasSource ? "" : problem;
  const shownPage = demo ? (active ? DEMO_PAGE : undefined) : hasSource ? page : undefined;
  const shownControl = demo && !active ? null : control;

  return {
    tab: shownTab,
    status: shownStatus,
    problem: shownProblem,
    page: shownPage,
    pointer: demo || !hasSource ? null : pointer,
    typing: demo || !hasSource ? null : typing,
    field: demo || !hasSource ? false : field,
    dialog: demo || !hasSource ? null : dialog,
    chooser: demo || !hasSource ? null : chooser,
    control: shownControl,
    take,
    release,
    reconnect: () => controller.current?.reconnect(),
    send: (events: Record<string, unknown>[]) => held.current?.input.send(events),
    wheel: (event: BrowserWheel) => held.current?.input.wheel(event),
    go(event: Record<string, unknown>) {
      setField(false);
      held.current?.input.send([event]);
    },
    answer(accept: boolean, promptText?: string) {
      held.current?.input.send([{ type: "dialog", accept, promptText }]);
      setDialog(null);
    },
    async choose(pick: () => Promise<Parameters<typeof chooseBrowserFiles>[2]>) {
      const target = current.current;
      const input = held.current?.input;
      setChooser(null);
      if (!provider || !target || !input) return;
      const files = await pick().catch((error: unknown) => {
        showNotice({ tone: "error", title: detail(error, "Couldn't open the file picker.") });
        return [];
      });
      if (current.current === target && held.current?.input === input)
        await chooseBrowserFiles(provider, target, files);
    },
  };
}
