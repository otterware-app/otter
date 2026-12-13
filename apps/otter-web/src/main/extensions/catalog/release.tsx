import { useState } from "react";
import { PERMISSION_LABELS, type ExtensionPermission, type ExtensionRelease } from "@otterware/sdk";
import type { CatalogRequest, CatalogSource, InstalledExtension } from "@otterware/sdk/host";
import { Badge } from "@otter/ui/components/badge";
import { Checkbox } from "@otter/ui/components/checkbox";
import { Dialog } from "@otter/ui/components/dialog";
import { appPlatform } from "../registry";
import { useCatalogChange, useDirectory } from "./state";

export const sources: Record<CatalogSource, string> = {
  directory: "Otter directory",
  private: "Private catalog",
  developer: "Development file",
};

const platformName = { mac: "macOS", linux: "Linux", web: "Web" };

export type Review = {
  session: CatalogRequest;
  release: ExtensionRelease;
  installed?: InstalledExtension | null;
  source: CatalogSource;
} & ({ op: "install" | "update" | "rollback" } | { op: "import"; json: string });

export function permissionDefaults(
  release: ExtensionRelease,
  installed?: InstalledExtension | null,
) {
  return release.otter.permissions.filter((permission) => installed?.grants.includes(permission));
}

export function ReviewRelease({
  review,
  onClose,
  onSaved,
}: {
  review: Review;
  onClose(): void;
  onSaved(id: string): void;
}) {
  const { email } = useDirectory();
  const { release, installed, session, source } = review;
  const { otter: manifest, sha256, version } = release;
  const [grants, setGrants] = useState(() => permissionDefaults(release, installed));
  const change = useCatalogChange(session);
  const here = appPlatform() === "web" ? "this browser profile" : "this computer";
  const local = grants.includes("storage.local");
  const verb = review.op === "rollback" ? "Roll back" : installed ? "Update" : "Install";
  function grant(permission: ExtensionPermission, on: boolean) {
    setGrants((before) => {
      if (on) return [...before, permission];
      return permission === "storage.local" ? [] : before.filter((item) => item !== permission);
    });
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="large"
      title={`${verb} ${manifest.name}?`}
      description={`${manifest.id} · ${sources[source]} · v${version}`}
      confirmLabel={verb}
      confirmDisabled={!local || change.isPending}
      onConfirm={async () => {
        await change.mutateAsync(
          review.op === "import"
            ? { op: "import", json: review.json, grants, sha256 }
            : { op: review.op, id: manifest.id, sha256, grants },
          { onSuccess: () => onSaved(manifest.id) },
        );
      }}
    >
      <div className="space-y-4 text-sm">
        <p>{manifest.description}</p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-body">
          <dt className="text-muted-foreground">Publisher</dt>
          <dd className="break-all">{manifest.id.split(".")[0]}</dd>
          <dt className="text-muted-foreground">Compatible with</dt>
          <dd>{manifest.platforms.map((os) => platformName[os]).join(", ")}</dd>
          {email ? (
            <>
              <dt className="text-muted-foreground">Account</dt>
              <dd className="break-all">{email}</dd>
            </>
          ) : null}
        </dl>
        <p className="text-muted-foreground">{manifest.dataUse}</p>
        <fieldset className="space-y-3">
          <legend className="font-medium">Allow on this device</legend>
          {manifest.permissions.map((permission) => {
            const required = permission === "storage.local";
            const added = installed && !installed.release.otter.permissions.includes(permission);
            return (
              <label key={permission} className="flex items-start gap-2.5">
                <Checkbox
                  className="mt-0.5"
                  checked={grants.includes(permission)}
                  disabled={(!required && !local) || change.isPending}
                  onCheckedChange={(on) => grant(permission, on)}
                />
                <span className="flex-1">{PERMISSION_LABELS[permission]}</span>
                {required ? (
                  <Badge>Required</Badge>
                ) : added ? (
                  <Badge variant="secondary">New</Badge>
                ) : null}
              </label>
            );
          })}
        </fieldset>
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">SHA-256</summary>
          <code className="select-text break-all">{sha256}</code>
        </details>
        <p className="text-body text-muted-foreground">
          {source === "developer" ? "This file came from outside the Otter directory. " : null}
          Only {here} gets this extension. Its permissions and items stay here and are removed when
          you sign out.
        </p>
      </div>
    </Dialog>
  );
}
