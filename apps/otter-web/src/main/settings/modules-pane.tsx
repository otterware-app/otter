import { useNavigate } from "@tanstack/react-router";
import { setModuleEnabled, useModuleEnabled } from "@otter/client/modules";
import { Badge } from "@otter/ui/components/badge";
import { IconButton } from "@otter/ui/components/button";
import {
  SettingsGroup,
  SettingsPageContainer,
  SettingsSearchTarget,
  SettingsSection,
} from "@otter/ui/components/settings";
import { Switch } from "@otter/ui/components/switch";
import { toast } from "@otter/ui/components/toast";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import { ChevronRightIcon } from "lucide-react";

import { useAvailableAppModules, useEnabledAppModules } from "../modules/registry";
import type { AppModule } from "../modules/types";
import { moduleSearchAnchorId } from "./settings-catalog";

export function ModulesPane() {
  const modules = useAvailableAppModules();
  const enabledCount = useEnabledAppModules().length;
  const coreModules = modules.filter((mod) => mod.manifest.defaultEnabled !== false);
  const optionalModules = modules.filter((mod) => mod.manifest.defaultEnabled === false);

  const handleToggle = (id: string, on: boolean) => {
    if (!on && enabledCount <= 1) {
      toast.info("Keep at least one module on");
      return;
    }
    setModuleEnabled(id, on);
  };

  return (
    <SettingsPageContainer
      title="Modules"
      description="Choose which modules show in the sidebar. Turning a module off hides it across your devices without deleting your data."
    >
      {optionalModules.length > 0 ? (
        <>
          <SettingsSection title="Core modules">
            {coreModules.map((mod) => (
              <ModuleRow
                key={mod.id}
                module={mod}
                enabledCount={enabledCount}
                onToggle={handleToggle}
              />
            ))}
          </SettingsSection>
          <SettingsSection title="Optional modules">
            {optionalModules.map((mod) => (
              <ModuleRow
                key={mod.id}
                module={mod}
                enabledCount={enabledCount}
                onToggle={handleToggle}
              />
            ))}
          </SettingsSection>
        </>
      ) : (
        <SettingsGroup>
          {modules.map((mod) => (
            <ModuleRow
              key={mod.id}
              module={mod}
              enabledCount={enabledCount}
              onToggle={handleToggle}
            />
          ))}
        </SettingsGroup>
      )}
    </SettingsPageContainer>
  );
}

function ModuleRow({
  module: { manifest, Icon, settingsPane },
  enabledCount,
  onToggle,
}: {
  module: AppModule;
  enabledCount: number;
  onToggle: (id: string, on: boolean) => void;
}) {
  const navigate = useNavigate();
  const enabled = useModuleEnabled(manifest);
  const isLastEnabled = enabled && enabledCount <= 1;

  return (
    <SettingsSearchTarget
      id={moduleSearchAnchorId(manifest.id)}
      data-slot="settings-row"
      className="flex items-center justify-between gap-4 px-4 py-3 outline-none"
    >
      <div className={cn("flex min-w-0 flex-1 items-center gap-3", !enabled && "opacity-60")}>
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-foreground/[0.06] text-foreground">
          <Icon selected={false} className="size-[18px]" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-normal text-foreground">{manifest.title}</h3>
            {manifest.defaultEnabled === false ? (
              <Badge variant="outline" size="sm">
                Optional
              </Badge>
            ) : null}
          </div>
          <p className="mt-0.5 text-body leading-[18px] text-muted-foreground">
            {manifest.description}
          </p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {enabled && settingsPane ? (
          <HintTooltip label={`${manifest.title} settings`}>
            <IconButton
              label={`${manifest.title} settings`}
              onClick={() =>
                void navigate({ to: "/settings/$pane", params: { pane: settingsPane } })
              }
            >
              <ChevronRightIcon className="size-4" />
            </IconButton>
          </HintTooltip>
        ) : null}
        <HintTooltip
          label={
            isLastEnabled
              ? "Keep at least one module on"
              : enabled
                ? `Turn off ${manifest.title}`
                : `Turn on ${manifest.title}`
          }
        >
          <span className="flex">
            <Switch
              checked={enabled}
              disabled={isLastEnabled || manifest.toggleable === false}
              onCheckedChange={(on) => onToggle(manifest.id, on)}
              aria-label={`${enabled ? "Turn off" : "Turn on"} ${manifest.title}`}
            />
          </span>
        </HintTooltip>
      </div>
    </SettingsSearchTarget>
  );
}
