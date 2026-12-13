import { useEffect, useRef, useState } from "react";
import { CloudIcon, GlobeIcon, MonitorOffIcon } from "lucide-react";
import { controlBrowser } from "./input";
import {
  AgentCursor,
  DialogBanner,
  type PageField,
  type PagePointer,
  type Placer,
} from "./overlay";
import { createWebBrowserSession, type WebBrowserSessionState } from "./session";
import { faviconFor } from "@otter/browser/ui/browser-view";
import { browserFit, type PageDialog } from "@otter/client/agents/agent-browser";
import { useLatest } from "@otter/client/use-latest";
import { Spinner } from "@otter/ui/components/spinner";
import { cn } from "@otter/ui/lib/utils";
import type { ProviderKind } from "@otter/client/agents/api";
import { BrowserToolbar } from "./toolbar";
import { openScreencast } from "./screencast";
import { pickFiles } from "./pick-files";

/** The site's icon, as a browser tab shows it, marked as the agent's remote browser. */
export function AgentBrowserTabIcon({ page }: { page?: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  const icon = page ? faviconFor(page) : null;
  return (
    <span className="relative flex size-3.5 shrink-0">
      {icon && failed !== icon ? (
        <img
          src={icon}
          alt=""
          draggable={false}
          className="size-3.5 rounded-sm"
          onError={() => setFailed(icon)}
        />
      ) : (
        <GlobeIcon className="size-3.5" />
      )}
      <CloudIcon className="absolute -right-1.5 -bottom-1 size-2.5 rounded-full bg-canvas p-px text-muted-foreground" />
    </span>
  );
}

function usePageVisible(): boolean {
  const [visible, setVisible] = useState(() => document.visibilityState === "visible");
  useEffect(() => {
    const update = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  return visible;
}

export function AgentBrowser({
  provider,
  sessionId,
  agentName,
  activity,
  browsing = false,
  onPage,
}: {
  provider: ProviderKind;
  sessionId: string;
  agentName: string;
  activity: number;
  browsing?: boolean;
  onPage: (url: string | undefined) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const frameRef = useRef<{ cssWidth: number; cssHeight: number } | null>(null);
  const sessionRef = useRef<ReturnType<typeof createWebBrowserSession> | null>(null);
  const [pointer, setPointer] = useState<PagePointer | null>(null);
  const [field, setField] = useState<PageField | null>(null);
  const [dialog, setDialog] = useState<PageDialog | null>(null);
  const [state, setState] = useState<WebBrowserSessionState>({
    status: "connecting",
    problem: "",
    page: undefined,
    tab: null,
    controlling: false,
    taking: false,
    controlError: null,
  });
  const visible = usePageVisible();
  const visibleRef = useLatest(visible);
  const browsingRef = useLatest(browsing);
  const activityRef = useLatest(activity);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("bitmaprenderer");
    if (!canvas || !context) return;

    const session = createWebBrowserSession({
      provider,
      sessionId,
      visible: visibleRef.current,
      browsing: browsingRef.current,
      activity: activityRef.current,
      size: () => {
        const box = canvas.parentElement?.getBoundingClientRect();
        const scale = window.devicePixelRatio || 1;
        return {
          width: Math.round((box?.width ?? 1280) * scale),
          height: Math.round((box?.height ?? 800) * scale),
        };
      },
      onState: setState,
      onDialog: setDialog,
      onEvent(event, controlling) {
        const at = Date.now();
        if (event.type === "pointer")
          setPointer((p) => ({
            x: event.x,
            y: event.y,
            clicks: (p?.clicks ?? 0) + (event.click ? 1 : 0),
            at,
          }));
        else if (event.type === "typing")
          setField({ x: event.x, y: event.y, width: event.width, height: event.height, at });
        else if (event.type === "dialog") setDialog(event.dialog);
        else if (event.type === "dialogClosed") setDialog(null);
        else if (!controlling) return;
        else if (event.type === "clipboard")
          void navigator.clipboard.writeText(event.text).catch(() => {});
        else if (event.type === "fileChooser") {
          void session.pickFiles(() => pickFiles(event.multiple));
        }
      },
      openStream(view, handlers) {
        frameRef.current = null;
        return openScreencast(view, handlers, (bitmap, size) => {
          if (canvas.width !== bitmap.width) canvas.width = bitmap.width;
          if (canvas.height !== bitmap.height) canvas.height = bitmap.height;
          context.transferFromImageBitmap(bitmap);
          if (size) frameRef.current = size;
        });
      },
      attachControl: (send, onLost) =>
        controlBrowser(canvas, {
          frameSize: () => frameRef.current,
          send,
          onLost,
        }),
    });
    sessionRef.current = session;
    return () => {
      sessionRef.current = null;
      session.dispose();
    };
  }, [provider, sessionId, visibleRef, browsingRef, activityRef]);

  useEffect(() => {
    sessionRef.current?.update({ visible, browsing, activity });
  }, [visible, browsing, activity]);

  const { controlling, page } = state;
  const live = state.status === "live";
  useEffect(() => onPage(page), [page, onPage]);

  const place: Placer = (x, y) => {
    const canvas = canvasRef.current;
    const size = frameRef.current;
    if (!canvas || !size || !canvas.width || !canvas.height) return null;

    const fit = browserFit({ width: canvas.clientWidth, height: canvas.clientHeight }, canvas, {
      width: size.cssWidth,
      height: size.cssHeight,
    });
    if (!fit) return null;
    const point = fit.view({ x, y });
    return { left: point.x, top: point.y, scale: fit.scale };
  };
  const send = (event: { type: string; [key: string]: unknown }) => sessionRef.current?.send(event);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <BrowserToolbar
        key={JSON.stringify([state.tab?.profile, state.tab?.targetId, controlling])}
        state={state}
        agentName={agentName}
        send={send}
        onControl={(take) => sessionRef.current?.setControlling(take)}
      />
      <div className="relative min-h-0 flex-1 bg-muted/40">
        <canvas
          ref={canvasRef}
          tabIndex={controlling ? 0 : -1}
          aria-label={controlling ? `${agentName}'s browser, under your control` : undefined}
          className={cn(
            live ? "size-full object-contain object-top" : "invisible size-full",
            controlling && "cursor-default outline-none ring-2 ring-focus-ring ring-inset",
          )}
        />
        {live && !controlling ? (
          <AgentCursor pointer={pointer} field={field} place={place} />
        ) : null}
        {dialog ? (
          <DialogBanner
            key={dialog.message}
            dialog={dialog}
            agentName={agentName}
            controlling={controlling}
            onAnswer={(accept, promptText) => {
              if (!controlling) return;
              send({ type: "dialog", accept, ...(promptText === undefined ? {} : { promptText }) });
              setDialog(null);
            }}
          />
        ) : null}
        {state.status === "live" ? null : (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-6 text-center text-sm text-muted-foreground">
            {state.status === "connecting" ? (
              <Spinner className="size-5" />
            ) : (
              <>
                <MonitorOffIcon className="size-5" />
                <p>
                  {state.status === "closed"
                    ? `${agentName}'s browser tab isn't open or couldn't be identified. It shows here when ${agentName} browses again.`
                    : state.problem}
                </p>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
