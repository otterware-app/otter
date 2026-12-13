import { catalog } from "@otter/client/catalog";
import { CATALOG_LIMITS, type CatalogRequest, type ActiveExtension } from "@otterware/sdk/host";
import { ListChecksIcon, PlusIcon, SearchIcon } from "lucide-react";
import type { UiExtension, WorkspaceContribution } from "../types";
import type { Prompt } from "./actions";
import { ModuleSettings } from "./settings";
import { ListSidebar, ListWorkspace } from "./workspace";
import { catalogContributions } from "./contributions";

export function catalogSurfaces(
  { activation, manifest, connections }: ActiveExtension,
  current: () => CatalogRequest | undefined,
  prompt: (action: Prompt) => void,
): UiExtension {
  const { id } = manifest;
  const common = { activation, id, list: manifest.name, connections };
  const {
    commands,
    messageActions,
    search: find,
    declarations,
  } = catalogContributions(manifest, connections.length > 0);
  const { modules, settings } = declarations;
  return {
    manifest: { ...manifest, contributes: declarations },
    Icon: ListChecksIcon,
    modules: modules?.map((module): WorkspaceContribution => ({
      id: module.id,
      acceptsLocation: (location) =>
        location === module.home || connections.some((item) => item.id === location),
      Icon: ListChecksIcon,
      Sidebar: (props) => <ListSidebar {...props} id={id} />,
      Main: (props) => <ListWorkspace {...props} id={id} />,
      Settings: settings?.length ? () => <ModuleSettings id={id} /> : undefined,
    })),
    commands: commands?.map(({ id: contributionId, title, action }) => ({
      id: id + ":" + contributionId,
      title,
      keywords: manifest.name + " " + id,
      Icon: action === "list" ? SearchIcon : PlusIcon,
      run() {
        const session = current();
        if (session) prompt({ ...common, session, action, contributionId, title });
      },
    })),
    messageActions: messageActions?.map(({ id: contributionId, title }) => ({
      id: id + ":" + contributionId,
      label: title,
      menuLabel: title + "…",
      Icon: PlusIcon,
      run(selection) {
        const session = current();
        if (session)
          prompt({ ...common, session, action: "create", contributionId, title, selection });
      },
    })),
    paletteSearch: find
      ? {
          label: manifest.name,
          local: true,
          async search(query) {
            const session = current();
            const text = query.trim();
            if (!session || !text || text.length > CATALOG_LIMITS.query) return [];
            const matches = await catalog.search(session, id, find.id, text);
            if (session.revision !== current()?.revision) return [];
            return matches.map(({ connectionId, record }) => ({
              id: id + ":" + record.id,
              title: record.title,
              description: connections.find((item) => item.id === connectionId)?.name,
              Icon: ListChecksIcon,
              run() {
                if (session.revision === current()?.revision)
                  prompt({
                    ...common,
                    session,
                    action: "list",
                    contributionId: find.id,
                    title: find.title,
                    query: text,
                    connectionId,
                  });
              },
            }));
          },
        }
      : undefined,
  };
}
