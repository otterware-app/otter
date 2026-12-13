import type { ExtensionRelease } from "@otterware/sdk";
import { canUpdate, type CatalogEntry, type CatalogSnapshot } from "@otterware/sdk/host";
import { Badge } from "@otter/ui/components/badge";
import { Button } from "@otter/ui/components/button";
import { Dialog } from "@otter/ui/components/dialog";
import { SettingsGroup, SettingsRow } from "@otter/ui/components/settings";
import { ChevronRightIcon, ListChecksIcon, MailPlusIcon, PackageIcon } from "lucide-react";
import { itemCount } from "./connections";
import { sources, type Review } from "./release";
import { useCatalogChange } from "./state";

export function DirectoryRow({
  entry,
  release,
  action,
  open,
  onReview,
  snapshot,
}: {
  entry: CatalogEntry;
  release: ExtensionRelease;
  action?: string;
  open(): void;
  onReview(review: Review): void;
  snapshot: CatalogSnapshot;
}) {
  const { installed, blocked, source } = entry;
  const version =
    installed && installed.release.version !== release.version
      ? `v${installed.release.version} → v${release.version}`
      : `v${release.version}`;
  const { contributes } = release.otter;
  const Icon = contributes.modules?.length
    ? ListChecksIcon
    : contributes.messageActions?.length
      ? MailPlusIcon
      : PackageIcon;
  const state = blocked
    ? "Unavailable"
    : canUpdate(entry)
      ? "Update available"
      : !installed?.enabled
        ? "Off"
        : !installed.grants.length
          ? "Access off"
          : !installed.connections.length
            ? "Set up"
            : "On";
  return (
    <SettingsRow
      title={
        <Button
          variant="link"
          className="h-auto min-w-0 justify-start gap-2 whitespace-normal border-0 p-0 text-left font-medium text-foreground [overflow-wrap:anywhere]"
          onClick={open}
        >
          <Icon className="size-4 text-muted-foreground" />
          {release.otter.name}
        </Button>
      }
      className="[overflow-wrap:anywhere]"
      description={action ?? release.otter.description}
      status={`${entry.id.split(".")[0]} · ${sources[source]} · ${version}`}
      control={
        installed ? (
          <>
            <Badge variant={blocked ? "warning" : "secondary"}>{state}</Badge>
            <Button
              aria-label={`Manage ${release.otter.name}`}
              size="icon-sm"
              variant="ghost"
              onClick={open}
            >
              <ChevronRightIcon />
            </Button>
          </>
        ) : (
          <Button onClick={() => onReview({ session: snapshot, op: "install", release, source })}>
            Install
          </Button>
        )
      }
    />
  );
}

export function Unavailable({ snapshot }: { snapshot: CatalogSnapshot }) {
  const change = useCatalogChange(snapshot);
  const entries = snapshot.unavailable ?? [];
  return (
    <details>
      <summary className="cursor-pointer text-sm font-medium">
        Unavailable installations ({entries.length})
      </summary>
      <p className="my-2 text-body text-muted-foreground">
        Otter can’t load these extensions. Their access is off. Remove an installation only if
        you’re ready to delete its local items.
      </p>
      <SettingsGroup>
        {entries.map(({ id, count }) => (
          <SettingsRow
            key={id}
            title={id}
            description={itemCount(count)}
            control={
              <Dialog
                trigger={
                  <Button variant="ghost-destructive" disabled={change.isPending}>
                    Remove
                  </Button>
                }
                title={`Remove ${id}?`}
                description={`This deletes the installation and ${itemCount(count)} on this device. You can’t undo this.`}
                confirmLabel="Remove and delete data"
                confirmVariant="destructive"
                onConfirm={async () => {
                  await change.mutateAsync({ op: "uninstall", id });
                }}
              />
            }
          />
        ))}
      </SettingsGroup>
    </details>
  );
}
