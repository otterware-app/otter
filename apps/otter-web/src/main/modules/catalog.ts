import { workspaceSpace } from "@otter/client/places";
import { extensionModules } from "@otter/contracts/modules";
import { APP_SETTINGS_PANES } from "@otter/contracts/shell";
import type { UiExtension } from "../extensions/types";
import type { AppModule } from "./types";

export function moduleCatalog(extensions: readonly UiExtension[]) {
  const packages = new Set<string>();
  const reserved = new Set<string>([...APP_SETTINGS_PANES, "integrations"]);
  const routes = new Set<string>();
  const modes = new Set<string>();
  const spaces = new Set<string>();
  const modules: AppModule[] = [];

  for (const { manifest: owner, modules: surfaces = [] } of extensions) {
    claim(packages, owner.id, "extension");
    const declared = extensionModules(owner);
    for (const manifest of declared) {
      const { id } = manifest;
      if (reserved.has(id)) throw new Error(`Reserved module route: ${id}`);
      claim(routes, id, "module");
      const surface = surfaces.find((entry) => entry.id === id);
      if (!surface) throw new Error(`${owner.id} declares a module without a view: ${id}`);
      if (surface.acceptsLocation && !surface.acceptsLocation(manifest.home))
        throw new Error(`${owner.id} declares an invalid home for module ${id}`);
      const settings = owner.contributes.settings?.find((setting) => setting.id === id);
      if (!!settings !== !!surface.Settings)
        throw new Error(`${owner.id} has mismatched settings for module ${id}`);
      const common = {
        id,
        owner,
        manifest,
        Icon: surface.Icon,
        settingsPane: settings?.id,
        Settings: surface.Settings,
      };
      const entry: AppModule =
        "mode" in surface
          ? { ...common, mode: surface.mode, space: surface.space?.id, shell: surface }
          : {
              ...common,
              mode: `workspace:${id}`,
              space: workspaceSpace(id),
              workspace: { ...surface, ...manifest, extensionId: owner.id },
            };
      claim(modes, entry.mode, "mode");
      if (entry.space) claim(spaces, entry.space, "space");
      modules.push(entry);
    }
    if (surfaces.length !== declared.length)
      throw new Error(`${owner.id} provides duplicate or undeclared module views`);
  }
  modules.sort((a, b) => (a.manifest.order ?? Infinity) - (b.manifest.order ?? Infinity));
  return { extensions, modules };
}

function claim(ids: Set<string>, id: string, type: string) {
  if (ids.has(id)) throw new Error(`Duplicate ${type}: ${id}`);
  ids.add(id);
}
