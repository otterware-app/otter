import { useLatest } from "@otter/client/use-latest";
import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { setDraftOpener } from "@otter/extension-mail/ui/compose/undo-send";
import { SEARCH_MAILBOX } from "@otter/extension-mail/client/gmail-query";
import { useAccountSync } from "@otter/extension-mail/client/hooks";
import { getAccountColor, getAccountContrastColor } from "@otter/client/account-style";
import { mailApi } from "@otter/extension-mail/client/api";
import type { MailAccount, MessageSummary } from "@otter/extension-mail/client/types";
import {
  customFolderRules,
  customMailboxLook,
} from "@otter/extension-mail/client/custom-mailboxes";
import {
  ALL_MAIL_LABEL_ID,
  ARCHIVE_LABEL_ID,
  folderName,
} from "@otter/extension-mail/client/label-names";
import { GMAIL_CAPABILITIES } from "@otter/contracts";
import { capabilitiesOf } from "@otter/extension-mail/client/capabilities";
import { useMonochromeTheme } from "../theme/apply-theme";
import type { useMailboxes } from "../mailboxes";
import { modeOf, firstLabelOf, type Space, spansMailboxes as spanning } from "../shell/spaces";
import { openLink } from "@otter/extension-browser/ui/store";
import { type ChatChange } from "@otter/extension-agents/client/api";
import { appApi } from "../app-api";
import { type HomeRoutes, useWindowRequest } from "./use-routes";

function useCombined(space: Space | null, folder: string) {
  const id = space?.kind === "custom" ? space.id : null;
  const members = space?.kind === "custom" ? space.members : null;
  return useMemo(
    () =>
      id && members
        ? {
            id: `${id}:${folder}`,
            name: folderName(folder, GMAIL_CAPABILITIES) ?? folder,
            rules: customFolderRules(members, folder),
          }
        : null,
    [id, members, folder],
  );
}

function useAccountBrand(brand: string | null) {
  useEffect(() => {
    const root = document.documentElement.style;
    const props = ["--accent", "--accent-contrast", "--primary", "--primary-foreground", "--ring"];
    if (!brand) {
      for (const p of props) root.removeProperty(p);
      return;
    }
    const contrast = getAccountContrastColor(brand);
    root.setProperty("--accent", brand);
    root.setProperty("--accent-contrast", contrast);
    root.setProperty("--primary", brand);
    root.setProperty("--primary-foreground", contrast);
    root.setProperty("--ring", brand);

    return () => {
      for (const p of props) root.removeProperty(p);
    };
  }, [brand]);
}

type Mailboxes = ReturnType<typeof useMailboxes>;

function accountsOf(space: Space | null, firstAccountId: string | null) {
  const spaceId = space?.id ?? firstAccountId;
  if (space?.kind === "alias") {
    const parentId = space.alias.parent.id;
    return { owner: parentId, list: parentId, compose: parentId };
  }
  const list = spanning(space) ? firstAccountId : spaceId;
  const firstMember = space?.kind === "custom" ? space.members[0]?.account.id : undefined;
  return { owner: spaceId, list, compose: firstMember ?? list };
}

function brandColorOf(space: Space | null, owner: MailAccount | undefined): string | null {
  if (space?.kind === "custom") return getAccountColor(customMailboxLook(space.custom));
  if (space?.kind === "alias") return space.alias.color;
  return owner ? getAccountColor(owner) : null;
}

function openMessageOf(mailLoc: HomeRoutes["mailLoc"]) {
  if (!mailLoc?.messageId || modeOf(mailLoc.mailbox) !== "mail") {
    return { selectedMessageId: null, focusedMessageId: null };
  }
  return { selectedMessageId: mailLoc.messageId, focusedMessageId: mailLoc.focusId };
}

function labelActedOn(space: Space | null, label: string, reader: MailAccount | undefined) {
  if (label === SEARCH_MAILBOX) return null;
  if (space?.kind !== "custom") return spanning(space) ? null : label;
  const archivesWholeThreads = label === ARCHIVE_LABEL_ID && !capabilitiesOf(reader).archiveFolder;
  return archivesWholeThreads ? null : label;
}

export function useMailView({ space, mailLoc }: HomeRoutes, { accounts }: Mailboxes) {
  const firstAccountId = accounts[0]?.id ?? null;
  const accountOf = (id: string | null) => accounts.find((a) => a.id === id);
  const selectedLabelId = mailLoc?.label ?? "INBOX";
  const alias = space?.kind === "alias" ? space.alias : undefined;
  const spansMailboxes = spanning(space);
  const { owner, list, compose } = accountsOf(space, firstAccountId);
  const readerAccount = mailLoc?.account ?? list;

  useAccountSync(spansMailboxes ? null : owner);
  const monochrome = useMonochromeTheme();
  useAccountBrand(monochrome ? null : brandColorOf(space, accountOf(owner)));
  const combined = useCombined(space, selectedLabelId);

  return {
    ...openMessageOf(mailLoc),
    listAccount: list,
    readerAccount,
    composeAccountId: compose,
    effectiveSpaceId: space?.id ?? firstAccountId,
    selectedLabelId,
    listLabelId: labelActedOn(space, selectedLabelId, accountOf(readerAccount)),
    alias: selectedLabelId === SEARCH_MAILBOX ? undefined : alias,
    composeAddress: alias?.alias.address,
    combined,
    spansMailboxes,
  };
}

export function useMailLinks(
  { space, go, settings, initialized }: HomeRoutes,
  { accounts, aliases }: Mailboxes,
  closePeek: () => void,
) {
  const [autoFocusDraft, setAutoFocusDraft] = useState(true);
  const firstRealAccountId = accounts[0]?.id ?? null;
  const { openSettings } = settings;
  const handleSelectAccount = (mailbox: string) =>
    go({ mailbox, label: firstLabelOf(mailbox), messageId: null });
  const goToSpace = (mailbox: string, label?: string) => {
    closePeek();
    go({ mailbox, label: label ?? firstLabelOf(mailbox), messageId: null });
  };
  const goTo = (label: string | ((account: MailAccount) => string)) => {
    if (space?.kind === "custom") {
      go({
        mailbox: space.id,
        label: typeof label === "string" ? label : ARCHIVE_LABEL_ID,
        messageId: null,
      });
      return;
    }
    const mailbox = space?.kind === "alias" || space?.kind === "mailbox" ? space : null;
    const account = mailbox?.account ?? accounts[0];
    if (!account) return;
    go({
      mailbox: mailbox?.id ?? account.id,
      label: typeof label === "string" ? label : label(account),
      messageId: null,
    });
  };
  const handleSelectMessage = (
    messageId: string,
    accountId: string,
    focusId?: string,
    options?: { autoFocusDraft?: boolean },
  ) => {
    setAutoFocusDraft(options?.autoFocusDraft !== false);
    go({ messageId, account: accountId, focusId: focusId ?? null });
  };

  const openMessage = (owner: string, messageId: string, alias?: string) => {
    if (!accounts.some((a) => a.id === owner)) return;
    const aliasMailbox = aliases.find((a) => a.id === alias);
    const mailbox = aliasMailbox?.parent.id === owner ? aliasMailbox.id : owner;
    const stay = space?.id === mailbox || (!alias && space?.kind === "custom");
    setAutoFocusDraft(true);
    go({
      ...(stay ? {} : { mailbox, label: "INBOX" }),
      messageId,
      account: owner,
      focusId: null,
    });
  };
  const handlePaletteOpenMessage = (message: MessageSummary) => {
    const owner = message.accountId ?? firstRealAccountId;
    if (owner) openMessage(owner, message.id);
  };
  useWindowRequest(
    "mail:open",
    appApi.takePendingOpenMessage,
    (target) => openMessage(target.accountId, target.messageId, target.mailbox),
    initialized,
  );
  const queryClient = useQueryClient();
  const openChatChange = async ({ target }: ChatChange) => {
    if (target.kind === "theme") {
      openSettings({ pane: "appearance" });
    } else if (target.kind === "event") {
      if (target.url) openLink(target.url);
    } else if (target.kind === "label") {
      goToSpace(target.accountId, target.id);
    } else {
      let messageId: string;
      if (target.kind === "draft") {
        const version = await mailApi.getDraftVersion(target.accountId, target.id);
        if (!version.messageId) throw new Error("This draft was sent or deleted.");
        await mailApi.loadDraftVersion(target.accountId, target.id, version.messageId);
        messageId = version.messageId;
      } else {
        const messages = await mailApi.getThread(target.accountId, target.id);
        const message = messages.at(-1);
        if (!message) throw new Error("This conversation is no longer available.");
        messageId = message.id;
      }
      void queryClient.invalidateQueries({ queryKey: ["gmail:messages", target.accountId] });
      go({
        mailbox: target.accountId,
        label: target.kind === "draft" ? "DRAFT" : ALL_MAIL_LABEL_ID,
        messageId,
        account: null,
        focusId: null,
      });
    }
  };

  const open = useLatest((accountId: string, messageId: string) => {
    if (!accounts.some((a) => a.id === accountId)) return;
    setAutoFocusDraft(true);
    go({ mailbox: accountId, label: "DRAFT", messageId, account: null, focusId: null });
  });
  useEffect(
    () =>
      setDraftOpener(({ accountId, messageId }) => {
        void queryClient.invalidateQueries({ queryKey: ["gmail:messages", accountId] });
        void queryClient.invalidateQueries({ queryKey: ["gmail:combinedMessages"] });
        open.current(accountId, messageId);
      }),
    [queryClient, open],
  );

  return {
    autoFocusDraft,
    goToSpace,
    goTo,
    openChatChange,
    handleSelectMessage,
    handleSelectAccount,
    handlePaletteOpenMessage,
  };
}
