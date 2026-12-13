import type { ExtensionManifest } from "@otter/contracts/extensions";
import { moduleCatalog } from "../modules/catalog";
import type { MailSlots, UiExtension } from "./types";

export type MailContribution = {
  id: string;
  owner: string;
  optional: boolean;
  slots: MailSlots;
};

function mailSlots(extension: UiExtension): MailContribution[] {
  const owner = extension.manifest.id;
  const entries: MailContribution[] = [];
  if (
    extension.messageCards?.length ||
    extension.useMessageBody ||
    extension.useMessageNote ||
    extension.bodyLinks ||
    extension.useConversation ||
    extension.messageActions?.length
  ) {
    entries.push({ id: owner, owner, optional: false, slots: extension });
  }
  for (const feature of extension.mailFeatures ?? []) {
    entries.push({ id: feature.id, owner, optional: true, slots: feature });
  }
  return entries;
}

type Surface = "commands" | "messageActions" | "messageCards" | "messageBodies";

function checkHandlers(
  manifest: ExtensionManifest,
  surface: Surface,
  handlers: readonly { id: string }[],
  claimed: Set<string>,
) {
  const declarations = manifest.contributes[surface] ?? [];
  const missing = new Set(declarations.map(({ id }) => id));
  if (missing.size !== declarations.length)
    throw new Error(`${manifest.id} declares duplicate ${surface}`);
  for (const { id } of handlers) {
    if (!missing.delete(id))
      throw new Error(`${manifest.id} has an undeclared or duplicate ${surface} handler: ${id}`);
    claim(claimed, surface, id);
  }
  if (missing.size)
    throw new Error(`${manifest.id} is missing ${surface} handlers: ${[...missing].join(", ")}`);
}

function claim(claimed: Set<string>, surface: string, id: string) {
  const key = `${surface}:${id}`;
  if (claimed.has(key)) throw new Error(`Duplicate ${surface} contribution: ${id}`);
  claimed.add(key);
}

function checkSettings({ manifest, agent, mailFeatures, connection, modules }: UiExtension) {
  const { id, contributes } = manifest;
  const settings = contributes.settings ?? [];
  const panes = new Set(settings.map(({ id }) => id));
  if (panes.size !== settings.length) throw new Error(`${id} declares duplicate settings`);
  if (connection && (!contributes.connectionProviders?.length || !panes.has("accounts")))
    throw new Error(`${id} provides an undeclared account connection`);

  for (const pane of panes) {
    if (modules?.some((module) => module.id === pane && module.Settings)) continue;
    if (pane === "accounts" && connection?.Settings) continue;
    if (pane === "agents" && agent?.Settings) continue;
    if (pane === "mail" && mailFeatures?.length) continue;
    if (pane === "extensions" && manifest.permissions) continue;
    throw new Error(`${id} is missing settings handlers for ${pane}`);
  }
}

export function registerContributions(extensions: readonly UiExtension[]) {
  const catalog = moduleCatalog(extensions);
  const mail: MailContribution[] = [];
  const claimed = new Set<string>();
  for (const extension of extensions) {
    const { manifest, commands, agent, paletteSearch, mailFeatures } = extension;
    const { contributes, id } = manifest;
    const entries = mailSlots(extension);
    mail.push(...entries);
    for (const feature of mailFeatures ?? []) claim(claimed, "mail feature", feature.id);
    for (const type of contributes.agentTypes ?? []) claim(claimed, "agent type", type.id);
    for (const provider of contributes.connectionProviders ?? [])
      claim(claimed, "connection provider", provider.id);
    for (const search of contributes.search ?? []) claim(claimed, "search", search.id);
    checkHandlers(manifest, "commands", commands ?? [], claimed);
    checkHandlers(
      manifest,
      "messageActions",
      entries.flatMap(({ slots }) => slots.messageActions ?? []),
      claimed,
    );
    checkHandlers(
      manifest,
      "messageCards",
      entries.filter(({ slots }) => slots.messageCards?.length),
      claimed,
    );
    checkHandlers(
      manifest,
      "messageBodies",
      entries.filter(({ slots }) => slots.useMessageBody),
      claimed,
    );
    if (!!contributes.agentTypes?.length !== !!agent)
      throw new Error(`${id} has mismatched agent settings`);
    if ((contributes.search?.length ?? 0) !== Number(!!paletteSearch))
      throw new Error(`${id} has mismatched search handlers`);
    checkSettings(extension);
  }
  return { ...catalog, mail };
}
