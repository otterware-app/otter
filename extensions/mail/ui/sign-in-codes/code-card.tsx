import { toast } from "@otter/ui/components/toast";
import { useEffect, useState } from "react";
import { track } from "@otter/client/usage";
import { CheckIcon, CopyIcon, KeyRoundIcon } from "lucide-react";
import { Button } from "@otter/ui/components/button";

export function CodeCard({ code, onTrash }: { code: string; onTrash?: () => void }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = () =>
    void navigator.clipboard.writeText(code).then(
      () => {
        setCopied(true);
        track("plugin_used", { plugin: "sign-in-codes", action: onTrash ? "copy_trash" : "copy" });
        onTrash?.();
      },
      () => toast.error("Couldn't copy"),
    );

  return (
    <div className="mb-4 flex items-center gap-3 rounded-2xl border border-border/60 bg-card p-3">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent-surface">
        <KeyRoundIcon className="size-4 text-muted-foreground" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-body text-muted-foreground">Verification code</div>
        <div className="truncate font-mono text-lg font-semibold tracking-wider text-foreground select-all">
          {code}
        </div>
      </div>
      <Button size="sm" onClick={copy}>
        {copied ? <CheckIcon /> : <CopyIcon />}
        {copied ? "Copied" : onTrash ? "Copy & trash" : "Copy"}
      </Button>
    </div>
  );
}
