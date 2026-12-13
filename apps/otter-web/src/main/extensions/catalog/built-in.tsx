import { useNavigate } from "@tanstack/react-router";
import { Badge } from "@otter/ui/components/badge";
import { Button } from "@otter/ui/components/button";
import { SettingsGroup, SettingsRow, SettingsSection } from "@otter/ui/components/settings";
import { ChevronRightIcon, PackageIcon } from "lucide-react";

import type { SettingsPane } from "../../app-api";
import { moduleSearchAnchorId } from "../../settings/settings-catalog";
import { useExtensionState } from "../registry";
import type { ModuleSettingsProps, UiExtension } from "../types";
import { Provides, type Capability } from "./provides";
import { useDirectory } from "./state";

type State = ReturnType<typeof useExtensionState>;

function summary({ manifest, mailFeatures }: UiExtension, state: State) {
  if (!state.active.has(manifest.id)) return "Off";
  if (
    state.enabledModules.some((module) => module.owner === manifest) &&
    !state.visibleModules.some((module) => module.owner === manifest)
  )
    return "Hidden in sidebar";
  const off = mailFeatures?.filter(({ id }) => state.disabledFeatures.has(id)).length;
  if (off) return off === 1 ? "1 feature off" : `${off} features off`;
  return null;
}

type OpenExtension = ModuleSettingsProps["onSelect"];

export function BuiltInRow({
  extension,
  onSelect,
  action,
  compact = false,
}: {
  extension: UiExtension;
  onSelect: OpenExtension;
  action?: string;
  compact?: boolean;
}) {
  const { manifest } = extension;
  const Icon =
    extension.Icon ?? extension.agent?.Icon ?? extension.modules?.[0]?.Icon ?? PackageIcon;
  const status = summary(extension, useExtensionState());
  return (
    <Button
      variant="ghost"
      aria-label={manifest.name}
      className={
        "h-auto min-h-12 w-full min-w-0 justify-start gap-3 px-4 py-3 text-body " +
        (compact ? "rounded-xl border-border/60" : "rounded-none border-0")
      }
      onClick={() => onSelect(manifest.id)}
    >
      <Icon className="size-4" />
      <span className="flex min-w-0 flex-1 flex-col items-start text-left">
        <span className="w-full truncate text-sm font-medium">{manifest.name}</span>
        {compact ? (
          status ? (
            <span className="text-xs text-muted-foreground">{status}</span>
          ) : null
        ) : (
          <span className="w-full truncate text-body text-muted-foreground">
            {action ?? manifest.description}
          </span>
        )}
      </span>
      {!compact ? <Badge>{status ?? "Built in"}</Badge> : null}
      <ChevronRightIcon className="size-4 text-muted-foreground" />
    </Button>
  );
}

export function BuiltInList({
  entries,
  onSelect,
}: {
  entries: UiExtension[];
  onSelect: OpenExtension;
}) {
  const modules: UiExtension[] = [];
  const agents: UiExtension[] = [];
  const integrations: UiExtension[] = [];
  for (const entry of entries) {
    if (entry.modules?.length) modules.push(entry);
    else if (entry.agent) agents.push(entry);
    else integrations.push(entry);
  }
  return (
    <div className="space-y-6">
      <h2 className="sr-only">Built in</h2>
      {(
        [
          ["Modules", modules],
          ["Connections and features", integrations],
          ["Agent types", agents],
        ] as const
      ).map(([title, items]) =>
        items.length ? (
          <SettingsSection key={title} title={title} variant="plain">
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))] gap-2">
              {items.map((extension) => (
                <BuiltInRow
                  key={extension.manifest.id}
                  extension={extension}
                  onSelect={onSelect}
                  compact
                />
              ))}
            </div>
          </SettingsSection>
        ) : null,
      )}
    </div>
  );
}

type Destination = { title: string; pane: SettingsPane; item?: string; target?: string };

function destinations(extension: UiExtension, state: State, signedIn: boolean) {
  const { manifest, connection, accountService, agent, mailFeatures } = extension;
  const links: Destination[] = [];
  for (const module of state.availableModules) {
    if (module.owner !== manifest) continue;
    const { title, defaultEnabled, toggleable } = module.manifest;
    if (state.enabledModules.includes(module) && module.settingsPane)
      links.push({ title: `${title} settings`, pane: module.settingsPane });
    if (toggleable !== false)
      links.push({
        title:
          defaultEnabled === false
            ? `Turn ${title} on or off`
            : `Show or hide ${title} in the sidebar`,
        pane: "modules",
        target: moduleSearchAnchorId(module.id),
      });
  }
  if (accountService)
    links.push({
      title: signedIn ? `Turn ${manifest.name} on or off` : `Sign in to manage ${manifest.name}`,
      pane: "accounts",
      item: accountService.item,
      target: signedIn ? accountService.target : undefined,
    });
  if (connection)
    links.push({
      title: `Manage or turn off ${manifest.name}`,
      pane: "accounts",
      item: manifest.id,
    });
  if (agent && state.enabledModules.some((module) => module.settingsPane === "agents"))
    links.push({
      title: signedIn ? "Add, configure or turn off agents" : "Sign in to manage agents",
      pane: "agents",
    });
  if (
    state.active.has(manifest.id) &&
    state.enabledModules.some((module) => module.settingsPane === "mail")
  )
    for (const feature of mailFeatures ?? [])
      links.push({ title: `Turn ${feature.name} on or off`, pane: "mail", target: feature.id });
  return links;
}

export function BuiltInDetails({ extension }: { extension: UiExtension }) {
  const navigate = useNavigate();
  const state = useExtensionState();
  const { manifest } = extension;
  const enabled = state.active.has(manifest.id);
  const { owner } = useDirectory();
  const links = destinations(extension, state, !!owner);
  const open = ({ pane, item, target }: Destination) =>
    void (item
      ? navigate({ to: "/settings/$pane/$item", params: { pane, item }, search: { target } })
      : navigate({ to: "/settings/$pane", params: { pane }, search: { target } }));
  function status(kind: Capability, id: string) {
    if (!enabled) return "Off";
    if (kind === "modules") {
      const module = state.enabledModules.find((entry) => entry.id === id);
      if (!module) return "Off";
      if (!state.visibleModules.includes(module)) return "Hidden";
    }
    if ((kind === "messageCards" || kind === "messageBodies") && state.disabledFeatures.has(id))
      return "Off";
    if (
      kind === "messageActions" &&
      !state.mail.some((entry) => entry.slots.messageActions?.some((action) => action.id === id))
    )
      return "Off";
  }

  return (
    <>
      <SettingsGroup>
        <SettingsRow
          title={manifest.name}
          description={manifest.description}
          status={`Built in · ${manifest.id}`}
          control={!enabled ? <Badge>Off</Badge> : undefined}
        />
        <SettingsRow title="Data use" description={manifest.dataUse} />
      </SettingsGroup>
      {links.length ? (
        <SettingsSection title="Manage">
          {links.map((link) => (
            <Button
              key={link.pane + ":" + (link.target ?? link.item ?? "")}
              variant="ghost"
              className="h-11 w-full justify-between rounded-none border-0 px-4 text-sm"
              onClick={() => open(link)}
            >
              {link.title}
              <ChevronRightIcon className="size-4 text-muted-foreground" />
            </Button>
          ))}
        </SettingsSection>
      ) : null}
      <Provides
        contributes={manifest.contributes}
        status={status}
        description={
          enabled && manifest.contributes.tools?.length
            ? "Agent tools follow your account access and approval settings."
            : undefined
        }
      />
    </>
  );
}
