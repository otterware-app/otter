import { useEffect, useRef, useState, type ReactNode } from "react";
import { AppWindowIcon, Code2Icon, DownloadIcon, EyeIcon, Table2Icon, XIcon } from "lucide-react";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@otter/ui/components/dialog";
import { features } from "../features";
import { formatAttachmentSize } from "@otter/extension-agents/client/chat-attachments";
import {
  MEDIA_KINDS,
  attachmentPreview,
  bytesOfBase64,
  decodeHtmlSource,
  decodeText,
  type PreviewKind,
} from "@otter/client/file-preview";
import { DomFind, isFindKey } from "./find";
import { PreviewContent, type LoadedFile } from "./preview-content";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { Button, IconButton } from "@otter/ui/components/button";
import { Spinner } from "@otter/ui/components/spinner";

export type PreviewFile = {
  name: string;
  mimeType: string;
  size: number;
  /** The file's bytes, as base64. */
  load: () => Promise<string>;
  onSave?: () => void;
  onOpen?: () => void;
};

export function AttachmentPreview({
  file,
  onClose,
}: {
  file: PreviewFile | null;
  onClose: () => void;
}) {
  const preview = file ? attachmentPreview(file.name, file.mimeType) : null;
  return (
    <Dialog open={file !== null && preview !== null} onOpenChange={(open) => !open && onClose()}>
      {file && preview ? (
        <DialogContent
          className="h-[85vh] max-w-5xl overflow-hidden bg-canvas!"
          initialFocus={false}
        >
          <PreviewSurface key={`${file.name}:${file.size}`} file={file} {...preview} />
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

export function FilePreview({ file }: { file: PreviewFile }) {
  const preview = attachmentPreview(file.name, file.mimeType);
  if (!preview)
    return (
      <div className="flex flex-1 items-center justify-center px-6 text-center text-sm text-muted-foreground">
        This file type can't be previewed.
      </div>
    );
  return <PreviewSurface key={`${file.name}:${file.size}`} file={file} inline {...preview} />;
}

type FileState =
  | { status: "loading" }
  | { status: "failed"; message: string }
  | { status: "loaded"; loaded: LoadedFile };

function readableText(kind: PreviewKind, bytes: Uint8Array) {
  if (kind === "html") return decodeHtmlSource(bytes);
  if (kind === "pdf" || MEDIA_KINDS.has(kind)) return null;
  return decodeText(bytes);
}

function useLoadedFile(file: PreviewFile, kind: PreviewKind, mimeType: string) {
  const [state, setState] = useState<FileState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    let url: string | null = null;
    // oxlint-disable-next-line react/set-state-in-effect -- Start an external attachment load with its loading state before the async result arrives.
    setState({ status: "loading" });
    void (async () => {
      try {
        const base64 = await file.load();
        if (cancelled) return;
        const bytes = bytesOfBase64(base64);
        const text = readableText(kind, bytes);
        url = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
        setState({ status: "loaded", loaded: { url, text, bytes } });
      } catch (err) {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : "Could not load this file.";
        setState({ status: "failed", message });
      }
    })();
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Re-run this DOM/reset lifecycle when its explicit trigger changes, even when the callback reads refs.
  }, [attempt, file, kind, mimeType]);
  return {
    state,
    fail: (message: string) => setState({ status: "failed", message }),
    retry: () => setAttempt((n) => n + 1),
  };
}

function PreviewSurface({
  file,
  kind,
  mimeType,
  inline = false,
}: {
  file: PreviewFile;
  kind: PreviewKind;
  mimeType: string;
  inline?: boolean;
}) {
  const { state, fail, retry } = useLoadedFile(file, kind, mimeType);
  const [rendered, setRendered] = useState(true);
  const [find, setFind] = useState<number | null>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const loaded = state.status === "loaded" ? state.loaded : null;
  const isolatedPage = kind === "html" && rendered;
  const findable = !MEDIA_KINDS.has(kind) && !isolatedPage;

  return (
    <div
      ref={surfaceRef}
      tabIndex={-1}
      className="flex min-h-0 flex-1 flex-col outline-none"
      onKeyDown={(e) => {
        if (!findable || !isFindKey(e.nativeEvent)) return;
        e.preventDefault();
        e.stopPropagation();
        setFind((key) => (key ?? 0) + 1);
      }}
    >
      <PreviewHeader file={file} inline={inline}>
        <SourceToggle
          kind={kind}
          rendered={rendered}
          onToggle={() => setRendered((value) => !value)}
        />
      </PreviewHeader>
      {loaded?.text?.truncated && !isolatedPage ? (
        <div className="shrink-0 border-b border-border/60 px-4 py-1.5 text-xs text-muted-foreground">
          Showing the first 1 MB. Save the file to read all of it.
        </div>
      ) : null}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div ref={bodyRef} className="flex min-h-0 flex-1 flex-col">
          {state.status === "failed" ? (
            <div
              role="alert"
              className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-sm"
            >
              <p className="text-muted-foreground">{state.message}</p>
              <Button size="xs" onClick={retry}>
                Try again
              </Button>
            </div>
          ) : loaded ? (
            <PreviewContent
              kind={kind}
              name={file.name}
              mimeType={mimeType}
              loaded={loaded}
              rendered={rendered}
              onError={fail}
            />
          ) : (
            <div className="flex flex-1 items-center justify-center">
              <Spinner aria-label="Loading file" className="size-5" />
            </div>
          )}
        </div>
        {find !== null && findable && loaded ? (
          <div className="absolute top-3 right-3 z-10 w-72 max-w-[calc(100%-1.5rem)]">
            <DomFind
              root={bodyRef}
              label={`Find in ${file.name}`}
              focusKey={find}
              onClose={() => {
                setFind(null);
                surfaceRef.current?.focus();
              }}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}

function PreviewHeader({
  file,
  inline,
  children,
}: {
  file: PreviewFile;
  inline: boolean;
  children: ReactNode;
}) {
  return (
    <div className="flex h-11 shrink-0 items-center gap-1 border-b border-border/60 ps-4 pe-2">
      {inline ? (
        <span className="min-w-0 truncate text-sm font-medium">{file.name}</span>
      ) : (
        <DialogTitle className="min-w-0 truncate text-sm font-medium">{file.name}</DialogTitle>
      )}
      <span className="ms-1 shrink-0 text-xs text-muted-foreground tabular-nums">
        {formatAttachmentSize(file.size)}
      </span>
      <span className="flex-1" />
      {children}
      {features.openFiles && file.onOpen ? (
        <HintTooltip label="Open in default app">
          <IconButton label="Open in default app" onClick={file.onOpen}>
            <AppWindowIcon className="size-4" />
          </IconButton>
        </HintTooltip>
      ) : null}
      {file.onSave ? (
        <HintTooltip label="Save…">
          <IconButton label="Save" onClick={file.onSave}>
            <DownloadIcon className="size-4" />
          </IconButton>
        </HintTooltip>
      ) : null}
      {inline ? null : (
        <HintTooltip label="Close">
          <DialogClose render={<IconButton label="Close" />}>
            <XIcon className="size-4" />
          </DialogClose>
        </HintTooltip>
      )}
    </div>
  );
}

const RENDERED_VIEW: Partial<Record<PreviewKind, { label: string; icon: ReactNode }>> = {
  markdown: { label: "Show rendered", icon: <EyeIcon className="size-4" /> },
  html: { label: "Show rendered", icon: <EyeIcon className="size-4" /> },
  table: { label: "Show table", icon: <Table2Icon className="size-4" /> },
};
const SOURCE_VIEW = { label: "Show source", icon: <Code2Icon className="size-4" /> };

function SourceToggle({
  kind,
  rendered,
  onToggle,
}: {
  kind: PreviewKind;
  rendered: boolean;
  onToggle: () => void;
}) {
  const renderedView = RENDERED_VIEW[kind];
  if (!renderedView) return null;
  const { label, icon } = rendered ? SOURCE_VIEW : renderedView;
  return (
    <HintTooltip label={label}>
      <IconButton label={label} active={!rendered} onClick={onToggle}>
        {icon}
      </IconButton>
    </HintTooltip>
  );
}
