import { mailApi } from "@otter/client/mail/api";
import type { MessageDetail, MessageSummary } from "@otter/client/mail/types";
import { track } from "@otter/client/usage";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import { ActionSheetIOS, Alert } from "react-native";

import { htmlToPlain } from "../compose-text.ts";
import { mailFailure } from "../mail-actions.tsx";
import type { Mailbox } from "../mailboxes.ts";
import { mailPointer, sendToAgent } from "../send-to-agent.ts";
import { useEmailLinks } from "../use-email-links.ts";
import { useScreenAction } from "../use-screen-action.ts";
import type { Compose } from "./use-thread-actions.ts";

export function useMessageMenu(
  mailbox: Mailbox,
  message: MessageSummary,
  detail: MessageDetail | null | undefined,
  agents: boolean,
  onCompose: Compose,
) {
  const { id: account, email } = mailbox.account;
  const screen = useScreenAction();
  const [showAddress, setShowAddress] = useState(false);
  const [selection, setSelection] = useState("");
  const openLink = useEmailLinks(mailbox.look.id);
  const [translationOpen, setTranslationOpen] = useState(false);
  const sourceText = useMemo(
    () => detail?.bodyText || htmlToPlain(detail?.bodyHtml ?? ""),
    [detail],
  );
  const unsubscribe = useQuery({
    queryKey: ["gmail:unsubscribe", account, message.id],
    queryFn: () => mailApi.getUnsubscribe(account, message.id, message.fromEmail),
    enabled: Boolean(detail),
  });
  const onSelection = useCallback(async (text: string) => {
    setSelection(text);
  }, []);

  function unsubscribeConfirm() {
    const current = screen.capture();
    Alert.alert("Unsubscribe?", `Unsubscribe from mail from ${message.fromEmail}?`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Unsubscribe",
        onPress: () => {
          if (!current()) return;
          void screen
            .run("unsubscribe", async (stillHere) => {
              const result = await mailApi.unsubscribe(account, message.id);
              if (!stillHere()) return;
              if ("openUrl" in result) await openLink(result.openUrl);
              else Alert.alert("Unsubscribed");
              if (stillHere()) await unsubscribe.refetch();
            })
            .catch(mailFailure);
        },
      },
    ]);
  }

  function open() {
    const current = screen.capture();
    const draft = message.labelIds.includes("DRAFT");
    const options: { title: string; run: () => void }[] = draft
      ? [{ title: "Edit draft", run: () => onCompose("draft", message) }]
      : [
          { title: "Reply", run: () => onCompose("reply", message) },
          { title: "Reply all", run: () => onCompose("replyAll", message) },
          { title: "Forward", run: () => onCompose("forward", message) },
        ];
    options.push({
      title: showAddress ? "Hide details" : "Show details",
      run: () => setShowAddress(!showAddress),
    });
    if (sourceText.trim())
      options.push({
        title: "Translate",
        run: () => {
          track("plugin_used", { plugin: "translation", action: "translate" });
          setTranslationOpen(true);
        },
      });
    if (agents)
      options.push({
        title: selection ? "Send selection to agent" : "Send to agent",
        run: () => sendToAgent([mailPointer(email, message, selection)]),
      });
    if (unsubscribe.data && !unsubscribe.data.unsubscribed)
      options.push({ title: "Unsubscribe", run: unsubscribeConfirm });
    ActionSheetIOS.showActionSheetWithOptions(
      {
        title: "Message actions",
        options: [...options.map(({ title }) => title), "Cancel"],
        cancelButtonIndex: options.length,
      },
      (index) => {
        if (current()) options[index]?.run();
      },
    );
  }

  return {
    open,
    openLink,
    showAddress,
    sourceText,
    selection,
    onSelection,
    translationOpen,
    dismissTranslation: () => setTranslationOpen(false),
  };
}
