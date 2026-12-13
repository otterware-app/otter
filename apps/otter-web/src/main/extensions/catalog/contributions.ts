import type { Contribution, ExtensionManifest } from "@otterware/sdk";

export function catalogContributions(manifest: ExtensionManifest, connected: boolean) {
  const { id, contributes } = manifest;
  const modules = contributes.modules?.map((module) => ({
    ...module,
    id: "ext-" + id.replace(".", "--") + "--" + module.id,
    home: "home",
  }));
  const settings = contributes.settings?.map((item) => ({
    ...item,
    id: modules?.[0]?.id ?? "extensions",
  }));
  const commands = connected ? contributes.commands : undefined;
  const messageActions = connected ? contributes.messageActions : undefined;
  const search = commands?.find((command) => command.action === "list");
  const scope = (item: Contribution) => ({ ...item, id: id + ":" + item.id });
  return {
    commands,
    messageActions,
    search,
    declarations: {
      modules,
      settings,
      connectionProviders: contributes.connectionProviders.map((item) => ({ ...item, id })),
      commands: commands?.map(scope),
      messageActions: messageActions?.map(scope),
      search: search ? [{ id, title: manifest.name }] : undefined,
      tools: connected ? contributes.tools : undefined,
    },
  };
}
