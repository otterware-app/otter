/** Ported from T3 Code (github.com/pingdotgg/t3code at a107f8a07, apps/web/src/components/settings/ThemeImportDialog.tsx; MIT, see THIRD_PARTY_NOTICES.md). */
import type { ThemeDefinition } from "@otter/shared/themes";
import { Alert } from "@otter/ui/components/alert";
import { Button } from "@otter/ui/components/button";
import { Dialog } from "@otter/ui/components/dialog";
import { cn } from "@otter/ui/lib/utils";
import { DownloadIcon, PlusIcon } from "lucide-react";
import { useEffect, useRef, useState, type DragEvent } from "react";
import { getCustomThemes } from "../../theme/custom-themes";
import {
  describeOversizedThemeFile,
  installAndActivateTheme,
  installThemeBatch,
  parseThemeJson,
  readThemeBatch,
  resolveThemeConflicts,
  type ImportableThemeFile,
} from "./import-theme";
import { ThemeJsonEditor } from "./theme-json-editor";

export function ThemeImportDialog({
  open,
  onOpenChange,
  onImported,
  onImportedMany,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onImported: (theme: ThemeDefinition) => boolean;
  /** Batch imports install without activating; the caller reports them. */
  onImportedMany: (themes: ReadonlyArray<ThemeDefinition>, context: { updated: boolean }) => void;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [json, setJson] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isReading, setIsReading] = useState(false);
  const [isDropTarget, setIsDropTarget] = useState(false);
  const [conflicts, setConflicts] = useState<ReadonlyArray<ThemeDefinition> | null>(null);
  const importRequestRef = useRef(0);

  useEffect(() => {
    // Reset on close too: a dialog dismissed mid-drag would otherwise reopen
    // still wearing the drop highlight.
    // oxlint-disable-next-line react/set-state-in-effect -- Discard the previous import session when the dialog closes.
    setIsDropTarget(false);
    if (!open) return;
    setJson("");
    setFileName(null);
    setError(null);
    setIsReading(false);
    setConflicts(null);
    return () => {
      importRequestRef.current += 1;
    };
  }, [open]);

  async function readThemeFiles(files: readonly ImportableThemeFile[]) {
    const [first] = files;
    if (!first) return;
    const requestId = ++importRequestRef.current;
    setIsReading(true);
    try {
      if (files.length === 1) {
        const oversized = describeOversizedThemeFile(first.size);
        if (oversized) {
          setError(oversized);
          return;
        }
        try {
          const text = await first.text();
          if (requestId !== importRequestRef.current) return;
          setJson(text);
          setFileName(first.name);
          setError(null);
        } catch {
          if (requestId === importRequestRef.current) {
            setError("Could not read that file. Paste the JSON below instead.");
          }
        }
        return;
      }

      const batch = await readThemeBatch(files);
      // A newer selection or a closed dialog must never install stale results.
      if (requestId !== importRequestRef.current) return;
      const result = installThemeBatch(batch.themes);
      const failures = [...batch.failures, ...result.failures];
      if (result.installed.length) onImportedMany(result.installed, { updated: false });
      if (failures.length) setError(failures.join(". "));
      else if (result.conflicts.length) setConflicts(result.conflicts);
      else if (result.installed.length) onOpenChange(false);
    } finally {
      if (requestId === importRequestRef.current) setIsReading(false);
    }
  }

  function resolveConflicts(mode: "update" | "copy") {
    if (!conflicts) return;
    const { resolved, failures } = resolveThemeConflicts(conflicts, mode, fileName);
    if (resolved.length) onImportedMany(resolved, { updated: mode === "update" });
    setConflicts(null);
    if (failures.length) setError(failures.join(". "));
    else onOpenChange(false);
  }

  function handleSubmit() {
    // Pasted text bypasses the file guard.
    const oversized = describeOversizedThemeFile(json.length);
    if (oversized) {
      setError(oversized);
      return;
    }
    try {
      const theme = parseThemeJson(json);
      if (getCustomThemes().some((existing) => existing.id === theme.id)) {
        setError(null);
        setConflicts([theme]);
        return;
      }
      installAndActivateTheme(theme, onImported);
      onOpenChange(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "That theme file is invalid.");
    }
  }

  function showDropTarget(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDropTarget(true);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) setError(null);
        onOpenChange(nextOpen);
      }}
      title="Add a theme"
      size="xl"
    >
      <div className="space-y-4">
        {conflicts ? (
          <div className="space-y-3">
            <div className="rounded-xl border border-border/70 bg-muted/20 p-3">
              <p className="text-sm font-medium">Already installed</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {conflicts.map((theme) => theme.label).join(", ")}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" onClick={() => resolveConflicts("update")}>
                Update existing
              </Button>
              <Button size="sm" variant="outline" onClick={() => resolveConflicts("copy")}>
                Keep both
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConflicts(null)}>
                Back
              </Button>
              <Button size="sm" variant="ghost" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div
              className={cn(
                "flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed px-3 py-3 transition-colors",
                isDropTarget
                  ? "border-focus-ring bg-accent-surface/20"
                  : "border-border/80 bg-muted/20",
              )}
              onDragEnter={showDropTarget}
              onDragOver={showDropTarget}
              onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null))
                  setIsDropTarget(false);
              }}
              onDrop={(event) => {
                event.preventDefault();
                setIsDropTarget(false);
                void readThemeFiles([...event.dataTransfer.files]);
              }}
            >
              <div className="min-w-0">
                <p className="text-sm font-medium">Theme file</p>
                <p className="truncate text-xs text-muted-foreground">
                  {fileName ?? "Drop Otter, T3 Code or VS Code .json files"}
                </p>
              </div>
              <Button
                disabled={isReading}
                size="sm"
                variant="outline"
                onClick={() => fileInputRef.current?.click()}
              >
                <DownloadIcon />
                {isReading ? "Reading…" : "Choose files"}
              </Button>
              <input
                ref={fileInputRef}
                accept=".json,application/json"
                className="sr-only"
                onChange={(event) => {
                  const files = [...(event.currentTarget.files ?? [])];
                  event.currentTarget.value = "";
                  void readThemeFiles(files);
                }}
                multiple
                type="file"
              />
            </div>
            <div className="space-y-2">
              <div className="flex items-baseline justify-between gap-3">
                <label className="text-sm font-medium" htmlFor="theme-json-editor">
                  Theme JSON
                </label>
              </div>
              <ThemeJsonEditor id="theme-json-editor" onChange={setJson} value={json} />
            </div>
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="ghost" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button disabled={!json.trim() || isReading} onClick={handleSubmit}>
                <PlusIcon />
                Add theme
              </Button>
            </div>
          </div>
        )}
        {error ? (
          <Alert aria-live="polite" variant="error">
            {error}
          </Alert>
        ) : null}
      </div>
    </Dialog>
  );
}
