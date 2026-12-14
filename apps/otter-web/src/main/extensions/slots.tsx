import { Fragment, useMemo, type ReactNode } from "react";

import type { MessageDetail, MessageSummary } from "@otter/extension-mail/client/types";
import { useExtensionState, useEnabledMailContributions, useEnabledExtensions } from "./registry";
import type {
  ConversationInput,
  MessageCardProps,
  MessageNote,
  MessageTarget,
  PaletteCommand,
  PaletteSearch,
  ConversationOutput,
} from "./types";
import { ContextMenuItem } from "@otter/ui/components/context-menu";
import { DropdownMenuItem } from "@otter/ui/components/dropdown-menu";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { IconButton } from "@otter/ui/components/button";

export function ExtensionMessageCards(props: MessageCardProps) {
  return useEnabledMailContributions().flatMap(({ id, slots }) =>
    (slots.messageCards ?? []).map((Card) => <Card key={`${id}:${Card.name}`} {...props} />),
  );
}

export function useExtensionMessageBody(accountId: string, detail: MessageDetail | undefined) {
  const { catalog, mail } = useExtensionState();
  let bodyHtml = detail?.bodyHtml ?? null;
  let bodyText = detail?.bodyText ?? null;
  const banners: ReactNode[] = [];
  const hiddenAttachmentIds = new Set<string>();
  for (const entry of catalog.mail) {
    const { useMessageBody } = entry.slots;
    if (!useMessageBody) continue;
    const enabled = mail.includes(entry);
    // oxlint-disable-next-line react/hooks -- Bundled hooks run in fixed order even when disabled.
    const out = useMessageBody({ accountId, detail, enabled });
    if (!enabled) continue;
    if (out.banner) banners.push(<Fragment key={entry.id}>{out.banner}</Fragment>);
    if (out.bodyHtml !== undefined) bodyHtml = out.bodyHtml;
    if (out.bodyText !== undefined) bodyText = out.bodyText;
    for (const id of out.hiddenAttachmentIds ?? []) hiddenAttachmentIds.add(id);
  }
  return { banner: banners, bodyHtml, bodyText, hiddenAttachmentIds };
}

export function useExtensionMessageNote(
  accountId: string,
  summary: MessageSummary,
  detail: MessageDetail | undefined,
): { note: MessageNote | undefined; pending: boolean } {
  const { catalog, mail } = useExtensionState();
  let note: MessageNote | undefined;
  let pending = false;
  for (const entry of catalog.mail) {
    const { useMessageNote } = entry.slots;
    if (!useMessageNote) continue;
    const enabled = mail.includes(entry);
    // oxlint-disable-next-line react/hooks -- Bundled hooks run in fixed order even when disabled.
    const out = useMessageNote({ accountId, summary, detail, enabled });
    if (!enabled) continue;
    note ??= out.note;
    pending ||= out.pending === true;
  }
  return { note, pending };
}

export type BodyLinkHandler = {
  id: string;
  answer: (href: string) => string | null;
  open: (answer: string) => void;
};

export function useExtensionBodyLinks(
  messageId: string,
  detail: MessageDetail | undefined,
): BodyLinkHandler[] {
  const enabled = useEnabledMailContributions();
  if (!detail) return [];
  return enabled.flatMap(({ id, slots: { bodyLinks } }) =>
    bodyLinks?.applies(detail)
      ? [
          {
            id,
            answer: bodyLinks.answer,
            open: (answer: string) => bodyLinks.open(messageId, answer),
          },
        ]
      : [],
  );
}

export function useExtensionConversation(input: Omit<ConversationInput, "enabled">) {
  const { catalog, mail } = useExtensionState();
  const outputs: ({ id: string } & ConversationOutput)[] = [];
  for (const entry of catalog.mail) {
    const { useConversation } = entry.slots;
    if (!useConversation) continue;
    const enabled = mail.includes(entry);
    // oxlint-disable-next-line react/hooks -- Bundled hooks run in fixed order even when disabled.
    const output = useConversation({ ...input, enabled });
    // Keep wrappers mounted when a feature is toggled so the reader retains its draft and scroll.
    outputs.push({ id: entry.id, wrap: output.wrap, menuItems: enabled ? output.menuItems : null });
  }
  return {
    wrap: (children: ReactNode) =>
      outputs.reduceRight<ReactNode>((inner, o) => (o.wrap ? o.wrap(inner) : inner), children),
    menuItems: outputs.map((o) =>
      o.menuItems ? <Fragment key={o.id}>{o.menuItems}</Fragment> : null,
    ),
  };
}

function useMessageActions() {
  return useEnabledMailContributions().flatMap(({ slots }) => slots.messageActions ?? []);
}

export function ExtensionToolbarActions({ target }: { target: MessageTarget }) {
  return useMessageActions()
    .filter((a) => a.toolbar)
    .map(({ id, label, Icon, run }) => (
      <HintTooltip key={id} label={label} side="bottom">
        <IconButton label={label} onClick={() => run(target)}>
          <Icon className="size-4" />
        </IconButton>
      </HintTooltip>
    ));
}

export function ExtensionMenuActions({ target }: { target: MessageTarget }) {
  return useMessageActions().map(({ id, label, menuLabel, Icon, run }) => (
    <DropdownMenuItem key={id} icon={<Icon className="size-4" />} onClick={() => run(target)}>
      {menuLabel ?? label}
    </DropdownMenuItem>
  ));
}

export function ExtensionContextMenuActions({ target }: { target: MessageTarget }) {
  return useMessageActions().map(({ id, label, menuLabel, Icon, run }) => (
    <ContextMenuItem key={id} icon={<Icon className="size-4" />} onClick={() => run(target)}>
      {menuLabel ?? label}
    </ContextMenuItem>
  ));
}

export function useExtensionCommands(): PaletteCommand[] {
  const enabled = useEnabledExtensions();
  return useMemo(() => enabled.flatMap((e) => e.commands ?? []), [enabled]);
}

export function useExtensionPaletteSearches(): (PaletteSearch & { id: string })[] {
  const enabled = useEnabledExtensions();
  return useMemo(
    () =>
      enabled.flatMap((e) => (e.paletteSearch ? [{ id: e.manifest.id, ...e.paletteSearch }] : [])),
    [enabled],
  );
}

export function ExtensionDialogs() {
  return useEnabledExtensions().map(({ manifest, Dialogs }) =>
    Dialogs ? <Dialogs key={manifest.id} /> : null,
  );
}
