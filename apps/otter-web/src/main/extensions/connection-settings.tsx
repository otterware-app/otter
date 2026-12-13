import { useNavigate } from "@tanstack/react-router";
import { ArrowLeftIcon, PuzzleIcon, ShieldIcon } from "lucide-react";
import { Switch } from "@otter/ui/components/switch";

import { availableExtensions, setExtensionEnabled, useExtensionState } from "./registry";
import type { UiExtension } from "./types";
import { Button } from "@otter/ui/components/button";
import { cn } from "@otter/ui/lib/utils";
import { SettingsPageContainer } from "@otter/ui/components/settings";

export function ExtensionIcon({ extension, size }: { extension?: UiExtension; size: "sm" | "lg" }) {
  const Icon = extension?.Icon ?? extension?.agent?.Icon ?? PuzzleIcon;
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center bg-foreground/[0.06] text-foreground",
        size === "lg" ? "size-12 rounded-xl" : "size-9 rounded-lg",
      )}
    >
      <Icon className={size === "lg" ? "size-6" : "size-[18px]"} />
    </span>
  );
}

export function connectionExtensions(): readonly UiExtension[] {
  return availableExtensions().filter((entry) => entry.connection);
}

export function ConnectionExtensionPage({ id }: { id: string }) {
  const navigate = useNavigate();
  const { available, active } = useExtensionState();
  const extension = available.find((entry) => entry.connection && entry.manifest.id === id);
  if (!extension?.connection) return null;
  const {
    manifest,
    connection: { Settings },
  } = extension;
  const enabled = active.has(id);

  return (
    <SettingsPageContainer key={id} className="space-y-8">
      <div className="space-y-5 px-[17px]">
        <Button
          size="sm"
          variant="ghost-muted"
          className="-ml-2.5"
          onClick={() => void navigate({ to: "/settings/$pane", params: { pane: "accounts" } })}
        >
          <ArrowLeftIcon />
          Accounts
        </Button>
        <header className="flex items-center gap-4">
          <ExtensionIcon extension={extension} size="lg" />
          <div className="min-w-0 flex-1">
            <h1
              data-slot="settings-page-title"
              className="text-2xl font-medium leading-7 tracking-[-0.01em] text-foreground"
            >
              {manifest.name}
            </h1>
            <p className="mt-0.5 text-sm text-muted-foreground">{manifest.description}</p>
          </div>
          <Switch
            checked={enabled}
            onCheckedChange={(checked) => setExtensionEnabled(id, checked)}
            aria-label={`${enabled ? "Turn off" : "Turn on"} ${manifest.name}`}
          />
        </header>
        <p className="flex items-start gap-2 text-body leading-[18px] text-muted-foreground">
          <ShieldIcon className="mt-px size-3.5 shrink-0" />
          {manifest.dataUse}
        </p>
      </div>
      <Settings />
    </SettingsPageContainer>
  );
}
