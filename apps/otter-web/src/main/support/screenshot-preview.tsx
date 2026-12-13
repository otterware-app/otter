import { useLayoutEffect, useRef } from "react";
import { XIcon } from "lucide-react";
import { IconButton } from "@otter/ui/components/button";

export function ScreenshotPreview({
  file,
  busy,
  onRemove,
}: {
  file: File;
  busy: boolean;
  onRemove?: () => void;
}) {
  const image = useRef<HTMLImageElement>(null);
  useLayoutEffect(() => {
    const element = image.current;
    if (!element) return;
    const url = URL.createObjectURL(file);
    element.src = url;
    return () => {
      element.removeAttribute("src");
      URL.revokeObjectURL(url);
    };
  }, [file]);
  return (
    <div className="flex items-center gap-3">
      <img
        ref={image}
        alt="Selected screenshot"
        className="max-h-16 max-w-24 rounded-lg border border-border/60 object-contain"
      />
      <div className="min-w-0 flex-1 text-xs text-muted-foreground">
        <p className="truncate">{file.name}</p>
        <p className="mt-1">Check for private mail before sharing.</p>
      </div>
      {onRemove ? (
        <IconButton label="Remove screenshot" size="icon-xs" disabled={busy} onClick={onRemove}>
          <XIcon />
        </IconButton>
      ) : null}
    </div>
  );
}
