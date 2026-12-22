import { useNavigate } from "@tanstack/react-router";
import type { ExtensionPermission, ExtensionRelease } from "@otterware/sdk";
import { PERMISSION_LABELS } from "@otterware/sdk";
import {
  activeExtensions,
  canUpdate,
  type CatalogSnapshot,
  type CatalogEntry,
  type CatalogRequest,
  type InstalledExtension,
} from "@otterware/sdk/host";
import { Button } from "@otter/ui/components/button";
import { Dialog } from "@otter/ui/components/dialog";
import { SettingsGroup, SettingsRow, SettingsSection } from "@otter/ui/components/settings";
import { Switch } from "@otter/ui/components/switch";
import { ArrowDownToLineIcon, HistoryIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { useExtensionState } from "../registry";
import { moduleSearchAnchorId } from "../../settings/settings-catalog";
import { catalogContributions } from "./contributions";
import { Provides, type Declarations, type Capability } from "./provides";
import { Connections, itemCount } from "./connections";
import { ReviewRelease, sources, type Review } from "./release";
import { useCatalogChange } from "./state";

function Permissions({
  installed,
  session,
  blocked,
}: {
  installed: InstalledExtension;
  session: CatalogRequest;
  blocked?: string;
}) {
  const {
    grants,
    release: { otter: manifest },
  } = installed;
  const change = useCatalogChange(session);
  function toggle(permission: ExtensionPermission, on: boolean) {
    const next = on
      ? [...grants, permission]
      : permission === "storage.local"
        ? []
        : grants.filter((item) => item !== permission);
    change.mutate({ op: "grants", id: manifest.id, grants: next });
  }
  return (
    <SettingsSection title="Permissions" description={manifest.dataUse}>
      {manifest.permissions.map((permission) => {
        const label = PERMISSION_LABELS[permission];
        return (
          <SettingsRow
            key={permission}
            title={label}
            description={
              permission === "storage.local"
                ? "Turning this off revokes all access. Existing items stay on this device."
                : undefined
            }
            control={
              <Switch
                aria-label={label}
                checked={grants.includes(permission)}
                disabled={
                  !!blocked ||
                  change.isPending ||
                  (permission !== "storage.local" && !grants.includes("storage.local"))
                }
                onCheckedChange={(on) => toggle(permission, on)}
              />
            }
          />
        );
      })}
    </SettingsSection>
  );
}

function InstalledContributions({
  entry,
  snapshot,
}: {
  entry: CatalogEntry;
  snapshot: CatalogSnapshot;
}) {
  const navigate = useNavigate();
  const { installed, latest, blocked } = entry;
  const { enabledModules, visibleModules } = useExtensionState();
  const manifest = (installed?.release ?? latest)?.otter;
  if (!manifest) return null;
  const declared = catalogContributions(manifest, true).declarations;
  const active = activeExtensions(snapshot).find((extension) => extension.manifest.id === entry.id);
  const granted: Declarations | undefined =
    active && catalogContributions(active.manifest, true).declarations;
  const live: Declarations | undefined =
    active && !active.connections.length
      ? catalogContributions(active.manifest, false).declarations
      : granted;
  const modules = enabledModules.filter((module) => module.owner.id === active?.manifest.id);

  function status(kind: Capability, id: string) {
    if (blocked) return "Unavailable";
    if (!installed) return;
    if (!installed.enabled) return "Off";
    if (!active && installed.grants.length) return "Unavailable";
    if (!granted?.[kind]?.some((item) => item.id === id)) return "Access off";
    if (!live?.[kind]?.some((item) => item.id === id)) return "Needs a connection";
    if (
      kind === "modules" &&
      modules.some((module) => module.id === id && !visibleModules.includes(module))
    )
      return "Hidden";
    return "Available";
  }
  return (
    <Provides
      contributes={declared}
      status={status}
      action={
        modules.length ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() =>
              void navigate({
                to: "/settings/$pane",
                params: { pane: "modules" },
                search: {
                  target: modules.length === 1 ? moduleSearchAnchorId(modules[0].id) : undefined,
                },
              })
            }
          >
            Sidebar settings
          </Button>
        ) : undefined
      }
    />
  );
}

type StartReview = (release: ExtensionRelease, op: "install" | "update" | "rollback") => void;
type CatalogChangeMutation = ReturnType<typeof useCatalogChange>;

export function Details({
  entry,
  session,
  onRemoved,
  inModule,
}: {
  entry: CatalogEntry;
  session: CatalogSnapshot;
  onRemoved?(): void;
  inModule?: boolean;
}) {
  const change = useCatalogChange(session);
  const [review, setReview] = useState<Review | null>(null);
  const { id, installed, latest, blocked, source } = entry;
  const release = installed?.release ?? latest;
  if (!release) return null;
  const { otter: manifest } = release;
  const startReview: StartReview = (release, op) =>
    setReview({ session, release, source, installed, op });
  return (
    <>
      <SettingsGroup>
        <SettingsRow
          title={inModule ? "Enable " + manifest.name : manifest.name}
          description={inModule ? undefined : manifest.description}
          status={`${id} · ${sources[source]} · v${release.version}`}
          control={
            installed ? (
              <Switch
                aria-label={`Enable ${manifest.name}`}
                checked={installed.enabled && !blocked}
                disabled={change.isPending || !!blocked}
                onCheckedChange={(enabled) => change.mutate({ op: "enable", id, enabled })}
              />
            ) : (
              <Button variant="primary" onClick={() => startReview(release, "install")}>
                Install
              </Button>
            )
          }
        />
        {!installed ? <SettingsRow title="Data use" description={manifest.dataUse} /> : null}
        {blocked ? <SettingsRow title="Extension unavailable" description={blocked} /> : null}
        {installed ? <InstalledVersionRows entry={entry} onReview={startReview} /> : null}
      </SettingsGroup>
      {installed ? (
        <>
          <Connections session={session} entry={entry} />
          <Permissions session={session} installed={installed} blocked={blocked} />
        </>
      ) : null}
      <InstalledContributions entry={entry} snapshot={session} />
      {installed ? (
        <RemoveExtension
          id={id}
          installed={installed}
          blocked={!!blocked}
          change={change}
          onRemoved={onRemoved}
        />
      ) : null}
      {review?.session === session ? (
        <ReviewRelease
          review={review}
          onClose={() => setReview(null)}
          onSaved={() => setReview(null)}
        />
      ) : null}
    </>
  );
}

function InstalledVersionRows({ entry, onReview }: { entry: CatalogEntry; onReview: StartReview }) {
  const { installed, latest, blocked } = entry;
  if (!installed) return null;
  const { release, previous, enabled } = installed;
  return (
    <>
      {!blocked && !enabled ? (
        <SettingsRow
          title="Turned off"
          description="Its items and permissions are saved. Its modules, actions and tools are off."
        />
      ) : null}
      {latest && canUpdate(entry) ? (
        <SettingsRow
          title={`Version ${latest.version} available`}
          description={
            latest.otter.name === release.otter.name
              ? "Review access before updating. Your lists will stay in place."
              : `This version is called ${latest.otter.name}. Review access before updating. Your lists will stay in place.`
          }
          control={
            <Button onClick={() => onReview(latest, "update")}>
              <ArrowDownToLineIcon /> Review update
            </Button>
          }
        />
      ) : null}
      {previous ? (
        <SettingsRow
          title="Previous version"
          description={`Version ${previous.version}`}
          control={
            <Button onClick={() => onReview(previous, "rollback")}>
              <HistoryIcon /> Roll back
            </Button>
          }
        />
      ) : null}
    </>
  );
}

function RemoveExtension({
  id,
  installed: { release, connections, enabled },
  blocked,
  change,
  onRemoved,
}: {
  id: string;
  installed: InstalledExtension;
  blocked: boolean;
  change: CatalogChangeMutation;
  onRemoved?(): void;
}) {
  const count = connections.reduce((sum, connection) => sum + connection.count, 0);
  const turnOff = async () => {
    await change.mutateAsync({ op: "enable", id, enabled: false });
  };
  return (
    <SettingsGroup>
      <SettingsRow
        title="Remove extension"
        description="Removes all access, connections and local items. Turn it off instead to keep your data."
        control={
          <Dialog
            trigger={
              <Button variant="ghost-destructive">
                <Trash2Icon /> Remove
              </Button>
            }
            title={`Remove ${release.otter.name}?`}
            description={`This revokes all permissions and deletes ${itemCount(count)} on this device. You can’t undo this.`}
            secondaryAction={
              enabled && !blocked ? { label: "Turn off instead", onClick: turnOff } : undefined
            }
            confirmLabel="Remove and delete data"
            confirmVariant="destructive"
            onConfirm={async () => {
              await change.mutateAsync({ op: "uninstall", id }, { onSuccess: () => onRemoved?.() });
            }}
          />
        }
      />
    </SettingsGroup>
  );
}
