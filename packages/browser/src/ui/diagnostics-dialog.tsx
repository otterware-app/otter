import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { Checkbox } from "@otter/ui/components/checkbox";
import { Dialog } from "@otter/ui/components/dialog";
import { Text } from "@otter/ui/components/text";
import { toast } from "@otter/ui/components/toast";
import { Toggle, ToggleGroup } from "@otter/ui/components/toggle-group";
import { desktopBridge } from "./bridge";

const WINDOWS = [5, 15, 60];

/** What the browser saw go wrong, to copy or save into a report: shown in full before it leaves. */
export function DiagnosticsDialog({ onClose }: { onClose: () => void }) {
  const [minutes, setMinutes] = useState(15);
  const [sites, setSites] = useState(false);
  const report = useQuery({
    queryKey: ["browser-diagnostics", minutes, sites],
    queryFn: () => desktopBridge().invoke<string>("browser:diagnostics", { minutes, sites }),
  });
  const text =
    report.data ?? (report.error ? `Couldn't read the diagnostics: ${report.error}` : "");
  return (
    <Dialog
      open
      onOpenChange={(next) => !next && onClose()}
      title="Browser Diagnostics"
      description="Failed requests and frames, popups, crashes, challenges, and when an agent was connected to a tab. Never page content, addresses' paths or queries, cookies, form input or private hosts."
      size="xl"
      confirmLabel="Copy"
      confirmDisabled={!report.data}
      onConfirm={async () => {
        if (!report.data) return;
        await navigator.clipboard.writeText(report.data);
        toast.success("Diagnostics copied");
      }}
      secondaryAction={
        report.data
          ? {
              label: "Save…",
              onClick: async () => {
                try {
                  if (await desktopBridge().invoke<boolean>("browser:saveDiagnostics", text)) {
                    toast.success("Diagnostics saved");
                  }
                } catch (error) {
                  toast.error(`Couldn't save the diagnostics: ${error}`);
                }
              },
            }
          : undefined
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <ToggleGroup
          aria-label="Time window"
          value={[String(minutes)]}
          onValueChange={(next) => {
            if (next[0]) setMinutes(Number(next[0]));
          }}
        >
          {WINDOWS.map((value) => (
            <Toggle key={value} value={String(value)}>
              Last {value} min
            </Toggle>
          ))}
        </ToggleGroup>
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <Checkbox checked={sites} onCheckedChange={(checked) => setSites(checked === true)} />
          Include site names
        </label>
      </div>
      <pre className="max-h-[40vh] min-h-40 overflow-auto rounded-lg bg-foreground/[0.04] p-3 font-mono text-xs whitespace-pre text-foreground select-text">
        {text}
      </pre>
      <Text variant="small" color="secondary">
        Site names are public host names only (challenges.cloudflare.com), for the tabs in the
        window you chose. Nothing is sent until you copy or save it.
      </Text>
    </Dialog>
  );
}
