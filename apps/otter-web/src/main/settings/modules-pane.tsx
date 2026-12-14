import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { setModuleVisible } from "../modules/installed-preferences";
import { Badge } from "@otter/ui/components/badge";
import { Button, IconButton } from "@otter/ui/components/button";
import { DirectorySearch } from "./directory-search";
import {
  SettingsGroup,
  SettingsPageContainer,
  SettingsSearchTarget,
  SettingsSection,
} from "@otter/ui/components/settings";
import { Switch } from "@otter/ui/components/switch";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import { ChevronRightIcon, PuzzleIcon } from "lucide-react";

import { useExtensionState } from "../extensions/registry";
import type { AppModule } from "../modules/types";
import { moduleSearchAnchorId } from "./settings-catalog";
import { COMPACT_MODULE_COUNT, filterModules, groupModules } from "../modules/directory";

export function ModulesPane({ target }: { target?: string }) {
  const navigate = useNavigate();
  const { availableModules, enabledModules, visibleModules } = useExtensionState();
  const [search, setSearch] = useState({ query: "", target });
  const setQuery = (query: string) => setSearch({ query, target });
  const searchable = availableModules.length > COMPACT_MODULE_COUNT;
  const { query } = search;
  if (query && (search.target !== target || !searchable)) setQuery("");
  const matches = filterModules(availableModules, query);
  const { builtIn, installed } = groupModules(matches);
  const standard = builtIn.filter((module) => module.manifest.defaultEnabled !== false);
  const optional = builtIn.filter((module) => module.manifest.defaultEnabled === false);
  const grouped = standard.length !== availableModules.length;

  const row = (module: AppModule) => (
    <ModuleRow
      key={module.id}
      module={module}
      visible={visibleModules.includes(module)}
      active={enabledModules.includes(module)}
      last={visibleModules.length === 1 && visibleModules[0] === module}
    />
  );
  return (
    <SettingsPageContainer
      title="Modules"
      description="Choose which modules appear in the sidebar. Hiding a module keeps its connections, background work and tools active."
      action={
        <Button
          variant="secondary"
          className="rounded-pill"
          onClick={() => void navigate({ to: "/settings/$pane", params: { pane: "extensions" } })}
        >
          <PuzzleIcon />
          Browse all extensions
        </Button>
      }
      className={searchable ? "space-y-6" : undefined}
    >
      {searchable ? (
        <DirectorySearch
          label="Search modules"
          placeholder="Search modules or extensions"
          query={query}
          onChange={setQuery}
        />
      ) : null}
      {!matches.length ? (
        <p role="status" className="text-center text-sm text-muted-foreground">
          No matching modules
        </p>
      ) : null}
      {standard.length ? (
        grouped ? (
          <SettingsSection title="Sidebar">{standard.map(row)}</SettingsSection>
        ) : (
          <SettingsGroup>{standard.map(row)}</SettingsGroup>
        )
      ) : null}
      {optional.length ? (
        <SettingsSection
          title="Optional modules"
          description="Turn on an optional module to add it to the sidebar and open its pages."
        >
          {optional.map(row)}
        </SettingsSection>
      ) : null}
      {installed.length ? (
        <SettingsSection title="From installed extensions">{installed.map(row)}</SettingsSection>
      ) : null}
    </SettingsPageContainer>
  );
}

function ModuleRow({
  module: { manifest, owner, Icon, settingsPane },
  visible,
  active,
  last,
}: {
  module: AppModule;
  visible: boolean;
  active: boolean;
  last: boolean;
}) {
  const navigate = useNavigate();
  const installed = !!owner.permissions;
  const sourceId = installed ? `settings-module-source-${manifest.id}` : undefined;
  const manage = installed ? `Manage ${owner.name}` : `${manifest.title} settings`;
  const [off, on] = manifest.defaultEnabled === false ? ["Turn off", "Turn on"] : ["Hide", "Show"];
  const label = `${visible ? off : on} ${manifest.title}` + (installed ? ` (${owner.id})` : "");
  return (
    <SettingsSearchTarget
      id={moduleSearchAnchorId(manifest.id)}
      data-slot="settings-row"
      className="flex items-center justify-between gap-4 px-4 py-3 outline-none"
    >
      <div className={cn("flex min-w-0 flex-1 items-center gap-3", !visible && "opacity-60")}>
        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-accent-surface text-foreground">
          <Icon selected={false} className="size-[18px]" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-normal text-foreground wrap-anywhere">{manifest.title}</h3>
            {manifest.defaultEnabled === false ? (
              <Badge variant="outline" size="sm">
                Optional
              </Badge>
            ) : null}
          </div>
          <p
            id={sourceId}
            className="mt-0.5 text-body leading-[18px] text-muted-foreground wrap-anywhere"
          >
            {installed
              ? manifest.title === owner.name
                ? owner.id
                : `${owner.name} · ${owner.id}`
              : manifest.description}
          </p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {active && (settingsPane || installed) ? (
          <HintTooltip label={manage}>
            <IconButton
              label={manage}
              className="rounded-pill"
              aria-describedby={sourceId}
              onClick={() =>
                void (settingsPane
                  ? navigate({ to: "/settings/$pane", params: { pane: settingsPane } })
                  : navigate({
                      to: "/settings/$pane/$item",
                      params: { pane: "extensions", item: owner.id },
                    }))
              }
            >
              <ChevronRightIcon className="size-4" />
            </IconButton>
          </HintTooltip>
        ) : null}
        <HintTooltip label={last ? "Keep at least one module visible" : label}>
          <span className="flex">
            <Switch
              checked={visible}
              disabled={last || manifest.toggleable === false}
              onCheckedChange={(on) => setModuleVisible(manifest.id, on)}
              aria-label={label}
            />
          </span>
        </HintTooltip>
      </div>
    </SettingsSearchTarget>
  );
}
