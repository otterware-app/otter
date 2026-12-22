import * as S from "effect/Schema";
import { readableItems } from "@otter/shared/schema";
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  Suspense,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useHandlers, useLatest } from "@otter/client/use-latest";
import { useQueryClient } from "@tanstack/react-query";
import {
  Maximize2Icon,
  Minimize2Icon,
  MinusIcon,
  PanelsTopLeftIcon,
  PenLineIcon,
  XIcon,
} from "lucide-react";
import { IconButton, Button } from "@otter/ui/components/button";
import { HintTooltip } from "@otter/ui/components/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import { toast } from "@otter/ui/components/toast";
import { useMailIdentity, mailIdentity } from "../../client/identity.ts";
import { principalFor, cachedPrincipal } from "../../client/mailbox-cache.ts";
import { mailApi } from "../../client/api.ts";
import { useAccounts } from "../../client/hooks.ts";
import { openSavedDraft } from "./undo-send";
import type { useComposer } from "./use-composer";

export type ComposeMode = "attached" | "floating" | "expanded" | "minimized" | "discarding";
type Mailbox = { accountId: string; principal?: string };
type SavedPointer = Mailbox & { draftId: string; messageId: string; sessionKey?: never };
type Pointer =
  | SavedPointer
  | (Mailbox & { sessionKey: string; draftId?: never; messageId?: never });

async function resolvePointer(p: Pointer): Promise<SavedPointer | null> {
  if (p.sessionKey === undefined) return p;
  const saved = await mailApi.getDraftForSession(p.accountId, p.sessionKey);
  return saved ? { accountId: p.accountId, principal: p.principal, ...saved } : null;
}

type Entry = { key: string; title: string; pointer?: Pointer; preview?: string };
type Session = Entry & {
  mount: HTMLDivElement;
  slot: HTMLDivElement;
  slotKey: string;
  render: (close: () => void) => ReactNode;
  leave: () => void;
  mode: ComposeMode;
  sourceId?: string;
};
type Host = {
  attach: (session: Session) => void;
  release: (key: string) => void;
};
type Controls = {
  mode: ComposeMode;
  show: (mode: ComposeMode) => void;
  close: () => void;
  registerClose: (fn: () => void) => () => void;
  describe: (title: string, pointer?: Pointer, preview?: string) => void;
};
export function useDetached() {
  const view = useContext(Presentation);
  return !!view && view.mode !== "attached";
}
const Workspace = createContext<Host | null>(null);
export const Presentation = createContext<Controls | null>(null);

export function ComposeSlot({
  children,
  onClose,
  sourceId,
}: {
  children: (close: () => void) => ReactNode;
  onClose: () => void;
  sourceId?: string;
}) {
  const host = useContext(Workspace);
  const slot = useRef<HTMLDivElement>(null);
  const [key] = useState(() => crypto.randomUUID());
  const [mount] = useState(() => {
    const target = document.createElement("div");
    target.className = "contents";
    target.dataset.composeMount = key;
    return target;
  });
  useLayoutEffect(() => {
    if (!host || !slot.current) return;
    if (!mount.parentElement) slot.current.appendChild(mount);
    host.attach({
      key,
      slotKey: key,
      slot: slot.current,
      mount,
      render: children,
      leave: onClose,
      sourceId,
      title: "New message",
      mode: "attached",
    });
  }, [host, children, key, mount, onClose, sourceId]);
  useEffect(() => {
    const node = slot.current;
    return () => {
      // Strict Mode replays effects while the slot and its live editor are still connected.
      if (!node?.isConnected) host?.release(key);
    };
  }, [host, key]);
  return host ? <div ref={slot} className="contents" data-compose-slot="" /> : children(onClose);
}

const pointerFields = { accountId: S.NonEmptyString };
const isPointer = S.is(
  S.Union([
    S.Struct({ ...pointerFields, sessionKey: S.NonEmptyString }),
    S.Struct({
      ...pointerFields,
      sessionKey: S.optional(S.Never),
      draftId: S.NonEmptyString,
      messageId: S.NonEmptyString,
    }),
  ]),
);
const readPointers = S.decodeUnknownSync(
  readableItems(S.declare((value): value is Pointer => isPointer(value))),
);
function loadDock(key: string): Entry[] {
  try {
    return readPointers(JSON.parse(localStorage.getItem(key) ?? "[]")).map((pointer) => ({
      key: crypto.randomUUID(),
      title: "Saved draft",
      pointer,
    }));
  } catch {
    return [];
  }
}

export const DockVisible = createContext(false);
type DraftChange = (target: { accountId?: string; messageId?: string } | undefined) => void;
export function ComposeWorkspace({
  children,
  onActiveDraft,
  panelWidth = 0,
}: {
  children: ReactNode;
  onActiveDraft?: DraftChange;
  panelWidth?: number;
}) {
  const owner = useMailIdentity();
  const storageKey = "otter:minimized-drafts:" + JSON.stringify(owner);
  return (
    <WorkspaceHost
      onActiveDraft={onActiveDraft}
      panelWidth={panelWidth}
      key={storageKey}
      storageKey={storageKey}
    >
      {children}
    </WorkspaceHost>
  );
}

function WorkspaceHost({
  children,
  storageKey,
  panelWidth,
  onActiveDraft,
}: {
  children: ReactNode;
  storageKey: string;
  panelWidth: number;
  onActiveDraft?: DraftChange;
}) {
  const accounts = useAccounts();
  const client = useQueryClient();
  const [sessions, setSessions] = useState<Session[]>([]);
  const [restored, setRestored] = useState(() => loadDock(storageKey));
  const [closers] = useState(() => new Map<string, () => void>());
  const [host] = useState<Host>(() => ({
    attach: (session) =>
      setSessions((prev) => {
        const current = prev.find((s) => s.slotKey === session.key);
        if (!current && session.sourceId) {
          const open = prev.find(
            (s) =>
              s.mode !== "attached" &&
              (s.sourceId === session.sourceId ||
                (s.pointer &&
                  JSON.stringify([s.pointer.accountId, s.pointer.messageId]) === session.sourceId)),
          );
          if (open)
            return prev.map((s) =>
              s === open
                ? {
                    ...s,
                    slot: session.slot,
                    slotKey: session.key,
                    leave: session.leave,
                    mode: "attached",
                  }
                : s,
            );
        }
        if (current && current.key !== session.key) return prev;
        if (!current) return [...prev, session];
        return current.mode === "attached"
          ? prev.map((s) =>
              s === current ? { ...s, render: session.render, leave: session.leave } : s,
            )
          : prev;
      }),
    release: (key) =>
      setSessions((prev) => prev.filter((s) => s.slotKey !== key || s.mode !== "attached")),
  }));
  const dismiss = (key: string) => {
    setSessions((prev) => prev.filter((s) => s.key !== key));
    setRestored((prev) => prev.filter((s) => s.key !== key));
  };
  const show = (key: string, mode: ComposeMode) => {
    setSessions((prev) =>
      prev.map((s) => {
        if (s.key === key) return { ...s, mode };
        if (
          (mode === "floating" || mode === "expanded") &&
          (s.mode === "floating" || s.mode === "expanded")
        )
          return { ...s, mode: "minimized" };
        return s;
      }),
    );
  };
  const describe = (key: string, title: string, pointer?: Pointer, preview?: string) => {
    setSessions((prev) => prev.map((s) => (s.key === key ? { ...s, title, pointer, preview } : s)));
    if (pointer)
      setRestored((prev) =>
        prev.filter(
          (s) =>
            s.pointer?.accountId !== pointer.accountId ||
            (pointer.sessionKey !== undefined
              ? s.pointer.sessionKey !== pointer.sessionKey
              : s.pointer.draftId !== pointer.draftId),
        ),
      );
  };
  const registerClose = (key: string, fn: () => void) => {
    closers.set(key, fn);
    return () => {
      closers.delete(key);
    };
  };
  const controls = useHandlers({ dismiss, show, describe, registerClose });
  const currentDock = useLatest(restored);
  const [toLoad] = useState(restored);
  useEffect(() => {
    if (!accounts.data) return;
    let cancelled = false;
    for (const entry of toLoad) {
      const p = entry.pointer;
      if (
        !p ||
        !currentDock.current.includes(entry) ||
        !accounts.data.some((a) => a.id === p.accountId) ||
        cachedPrincipal(client, p.accountId) !== p.principal
      )
        continue;
      const current = () =>
        !cancelled &&
        currentDock.current.includes(entry) &&
        cachedPrincipal(client, p.accountId) === p.principal;
      void resolvePointer(p)
        .then(async (saved) => {
          if (!current()) return;
          if (!saved) {
            setRestored((prev) => prev.filter((s) => s !== entry));
            return;
          }
          const detail = await mailApi
            .getMessage(saved.accountId, saved.messageId, { prefetch: true })
            .catch(() => null);
          if (!current()) return;
          setRestored((prev) =>
            prev.map((s) =>
              s !== entry
                ? s
                : {
                    ...s,
                    pointer: saved,
                    title: detail?.subject || detail?.to || detail?.snippet || "Saved draft",
                    preview: detail?.snippet || detail?.to,
                  },
            ),
          );
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [toLoad, client, accounts.data, currentDock]);
  const visible = (entry: Entry) =>
    !entry.pointer ||
    (!!accounts.data?.some((a) => a.id === entry.pointer?.accountId) &&
      principalFor(accounts.data, entry.pointer.accountId) === entry.pointer.principal);
  useLayoutEffect(() => {
    if (!accounts.data?.length) return;
    const dock = [...restored, ...sessions.filter((s) => s.mode === "minimized")].filter(
      (entry) =>
        entry.pointer &&
        accounts.data.some((a) => a.id === entry.pointer?.accountId) &&
        principalFor(accounts.data, entry.pointer.accountId) === entry.pointer.principal,
    );
    try {
      const pointers = dock.flatMap((s) => (s.pointer ? [s.pointer] : []));
      if (pointers.length) localStorage.setItem(storageKey, JSON.stringify(pointers));
      else localStorage.removeItem(storageKey);
    } catch {
      /* The live editors remain available without persistence. */
    }
  }, [storageKey, sessions, restored, accounts.data]);
  const restore = async (entry: Entry) => {
    const owner = mailIdentity.read();
    if ("mode" in entry) {
      show(entry.key, "floating");
      return;
    }
    const p = entry.pointer;
    if (
      !p ||
      !accounts.data?.some((a) => a.id === p.accountId) ||
      cachedPrincipal(client, p.accountId) !== p.principal
    )
      return;
    try {
      const current = () =>
        mailIdentity.read() === owner &&
        currentDock.current.some((s) => s.key === entry.key) &&
        cachedPrincipal(client, p.accountId) === p.principal;
      const saved = await resolvePointer(p);
      if (!current()) return;
      const latest = saved ? await mailApi.getDraftVersion(p.accountId, saved.draftId) : null;
      if (!current()) return;
      if (saved && latest?.messageId) {
        if (latest.messageId !== saved.messageId)
          await mailApi.loadDraftVersion(p.accountId, saved.draftId, latest.messageId);
        if (!current()) return;
        openSavedDraft({ accountId: p.accountId, messageId: latest.messageId });
      } else toast.info("This draft is no longer available.");
      dismiss(entry.key);
    } catch {
      toast.error("Couldn’t load the draft. Try again.");
    }
  };
  const [focused, setFocused] = useState<string | null>(null);
  const active = sessions.find(
    (s) => s.key === focused && visible(s) && s.mode !== "minimized" && s.mode !== "discarding",
  );
  const pointer = active?.pointer;
  const activeKey = active?.key;
  useLayoutEffect(() => {
    onActiveDraft?.(
      activeKey ? { accountId: pointer?.accountId, messageId: pointer?.messageId } : undefined,
    );
  }, [activeKey, onActiveDraft, pointer?.accountId, pointer?.messageId]);
  useEffect(() => {
    function select(event: Event) {
      if (!(event.target instanceof Element)) return;
      const mount = event.target.closest<HTMLElement>("[data-compose-mount]");
      if (mount) setFocused(mount.dataset.composeMount ?? null);
      else if (
        event.target.closest("[data-mail-list-pane],[data-mail-conversation],[data-app-sidebar]")
      )
        setFocused(null);
    }
    document.addEventListener("focusin", select, true);
    document.addEventListener("pointerdown", select, true);
    return () => {
      document.removeEventListener("focusin", select, true);
      document.removeEventListener("pointerdown", select, true);
    };
  }, []);
  const minimized = [...restored, ...sessions.filter((s) => s.mode === "minimized")]
    .filter(visible)
    .toReversed();
  const label = (s: Entry) =>
    s.preview && minimized.some((other) => other !== s && other.title === s.title)
      ? s.preview + " · " + s.title
      : s.title;
  return (
    <Workspace.Provider value={host}>
      <DockVisible.Provider value={minimized.length > 0}>
        {children}
        {sessions.filter(visible).map((s) => (
          <Surface panelWidth={panelWidth} key={s.key} session={s} controls={controls} />
        ))}
        {minimized.length > 0 && (
          <div
            data-draft-dock=""
            className="fixed bottom-3 left-1/2 z-30 flex max-w-[65vw] -translate-x-1/2 items-center gap-1.5"
          >
            {minimized.slice(0, 2).map((s) => (
              <div
                key={s.key}
                className="composer-tools flex min-w-0 items-center rounded-pill shadow-sm"
              >
                <Button
                  size="sm"
                  variant="ghost"
                  className="min-w-0 max-w-48 rounded-pill"
                  onClick={() => void restore(s)}
                  title={label(s)}
                >
                  <PenLineIcon className="size-3.5 shrink-0" />
                  <span className="truncate">{label(s)}</span>
                </Button>
                <IconButton
                  label={"Close " + label(s)}
                  onClick={() => {
                    const close = closers.get(s.key);
                    if (close) close();
                    else dismiss(s.key);
                  }}
                >
                  <XIcon className="size-3.5" />
                </IconButton>
              </div>
            ))}
            {minimized.length > 2 && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      size="sm"
                      className="composer-tools rounded-pill"
                      aria-label="More minimized drafts"
                    />
                  }
                >
                  +{minimized.length - 2}
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {minimized.slice(2).map((s) => (
                    <DropdownMenuItem key={s.key} onClick={() => void restore(s)}>
                      <span className="max-w-80 truncate">{label(s)}</span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        )}
      </DockVisible.Provider>
    </Workspace.Provider>
  );
}

function Surface({
  session: s,
  panelWidth,
  controls,
}: {
  session: Session;
  panelWidth: number;
  controls: {
    registerClose: (key: string, fn: () => void) => () => void;
    show: (key: string, mode: ComposeMode) => void;
    dismiss: (key: string) => void;
    describe: (key: string, title: string, pointer?: Pointer, preview?: string) => void;
  };
}) {
  const panel = useRef<HTMLDivElement>(null);
  const attached = s.mode === "attached";
  const actions = useHandlers({
    registerClose: (fn: () => void) => controls.registerClose(s.key, fn),
    close: () => {
      controls.dismiss(s.key);
      if (attached) s.leave();
    },
    show: (mode: ComposeMode) => {
      controls.show(s.key, mode);
      if (attached) s.leave();
    },
    describe: (title: string, pointer?: Pointer, preview?: string) =>
      controls.describe(s.key, title, pointer, preview),
  });
  const presentation = useMemo(() => ({ ...actions, mode: s.mode }), [actions, s.mode]);
  // An inline reply has no conversation container in the saved-draft slot.
  useLayoutEffect(() => {
    if (attached && !s.sourceId && s.key !== s.slotKey) actions.show("floating");
  }, [attached, s.sourceId, s.key, s.slotKey, actions]);
  // Move one portal target so Tiptap, selection, file handles and autosave keep their identity.
  useLayoutEffect(() => {
    const target = attached ? s.slot : panel.current;
    if (!target) return;
    if (s.mount.parentElement !== target) target.appendChild(s.mount);
    return () => s.mount.remove();
  }, [s.mount, s.slot, attached]);
  return (
    <>
      {!attached && (
        <div
          ref={panel}
          data-compose-window={s.mode}
          style={
            panelWidth && s.mode === "expanded"
              ? { insetInlineEnd: panelWidth + 12 }
              : panelWidth && s.mode === "floating"
                ? {
                    insetInlineEnd: "min(" + (panelWidth + 16) + "px, 55vw)",
                    width: "min(580px, max(40vw, calc(100vw - " + (panelWidth + 32) + "px)))",
                  }
                : undefined
          }
          className={
            s.mode === "minimized" || s.mode === "discarding"
              ? "hidden"
              : "fixed z-40 flex min-h-0 flex-col overflow-hidden rounded-2xl border border-border bg-canvas text-foreground shadow-xl " +
                (s.mode === "expanded"
                  ? "inset-x-3 bottom-3 top-(--workspace-topbar-height)"
                  : "bottom-16 end-4 h-[min(640px,76vh)] w-[min(580px,94vw)]")
          }
        />
      )}
      {createPortal(
        <Presentation.Provider value={presentation}>
          <Suspense fallback={null}>{s.render(actions.close)}</Suspense>
        </Presentation.Provider>,
        s.mount,
      )}
    </>
  );
}

function Saved() {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setVisible(false), 2000);
    return () => clearTimeout(timer);
  }, []);
  return visible ? "Saved" : null;
}

export function ComposeControls({ composer }: { composer: ReturnType<typeof useComposer> }) {
  const view = useContext(Presentation);
  const { draft, close } = composer;
  const action = (label: string, Icon: typeof MinusIcon, run: () => void) => (
    <HintTooltip label={label}>
      <IconButton label={label} disabled={composer.sending} onClick={run}>
        <Icon className="size-3.5" />
      </IconButton>
    </HintTooltip>
  );
  return (
    <div className="no-drag flex shrink-0 items-center gap-0.5">
      <span role="status" className="me-1 text-xs text-muted-foreground">
        {draft.saveState === "saving" ? "Saving…" : draft.saveState === "saved" ? <Saved /> : null}
      </span>
      {view && (
        <>
          {action("Minimize", MinusIcon, () => composer.present("minimized"))}
          {view.mode === "attached" &&
            action("Float", PanelsTopLeftIcon, () => composer.present("floating"))}
          {view.mode === "expanded"
            ? action("Restore size", Minimize2Icon, () => view.show("floating"))
            : action("Expand", Maximize2Icon, () => composer.present("expanded"))}
        </>
      )}
      {action("Close", XIcon, close)}
    </div>
  );
}
