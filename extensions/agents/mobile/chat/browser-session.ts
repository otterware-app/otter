import {
  awaitBrowserRelease,
  browserReleaseKey,
  chooseBrowserFiles,
  createBrowserViewController,
  followBrowser,
  holdBrowser,
  trackBrowserRelease,
  type BrowserEvent,
  type BrowserTab,
  type BrowserViewStatus,
  type PageDialog,
} from "../../client/agent-browser.ts";
import type { ProviderKind } from "../../client/api.ts";
import { useLatest } from "@otter/client/use-latest";
import { showNotice } from "@otter/mobile/notices";
import * as Clipboard from "expo-clipboard";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

import { errorDetail, openScreencast } from "./browser-screencast.ts";
import type {
  BrowserPageHandle,
  BrowserPointer,
  BrowserTyping,
  BrowserWheel,
} from "./browser-page.tsx";

const DEMO_TAB = { targetId: "demo" };
const DEMO_PAGE = "https://otterware.app/mail/changelog";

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

const isSameTab = (a: BrowserTab | null, b: BrowserTab | null) =>
  a?.targetId === b?.targetId && a?.profile === b?.profile;

type PageState = {
  tab: BrowserTab | null;
  status: BrowserViewStatus;
  problem: string;
  page: string | undefined;
  pointer: BrowserPointer | null;
  typing: BrowserTyping | null;
  field: boolean;
  dialog: PageDialog | null;
  chooser: boolean | null;
};

const EMPTY_PAGE = {
  tab: null,
  problem: "",
  page: undefined,
  pointer: null,
  typing: null,
  field: false,
  dialog: null,
  chooser: null,
};
const NO_SOURCE: PageState = { ...EMPTY_PAGE, status: "closed" };
const DEMO_PAUSED: PageState = { ...EMPTY_PAGE, status: "connecting" };
const DEMO_LIVE: PageState = { ...EMPTY_PAGE, status: "live", tab: DEMO_TAB, page: DEMO_PAGE };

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
      if (isSameTab(current.current, next)) return;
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
        const target = { targetId: view.targetId, profile: view.profile };
        return openScreencast(view.url, canvas, handlers, () =>
          followBrowser(provider, target, { onEvent, onDialog: setDialog }),
        );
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
    if (controlGen.current !== gen) return;
    if (!isSameTab(current.current, target) || held.current) return setControl(null);
    const lost = (error: unknown) => {
      if (held.current?.input !== input) return;
      release();
      showNotice({
        tone: "error",
        title: "Lost control of the browser",
        body: errorDetail(error, "The browser is no longer under your control."),
      });
    };
    const hold = holdBrowser(provider, target, lost);
    const input = controlInput(hold, lost);
    held.current = { provider, target, input };
    await hold.ready.catch(() => {});
    if (held.current?.input === input) setControl("held");
  }

  const shownPage = (): PageState => {
    if (demo) return active ? DEMO_LIVE : DEMO_PAUSED;
    if (!provider || !sessionId) return NO_SOURCE;
    return { tab, status, problem, page, pointer, typing, field, dialog, chooser };
  };

  return {
    ...shownPage(),
    control: demo && !active ? null : control,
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
        showNotice({ tone: "error", title: errorDetail(error, "Couldn't open the file picker.") });
        return [];
      });
      if (current.current === target && held.current?.input === input)
        await chooseBrowserFiles(provider, target, files);
    },
  };
}
