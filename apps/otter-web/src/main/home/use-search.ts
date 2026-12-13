import { useMailSearchProfile } from "@otter/extension-mail/client/search-profile";
import { useHandlers } from "@otter/client/use-latest";
import { track } from "@otter/client/usage";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { SEARCH_MAILBOX } from "@otter/extension-mail/client/gmail-query";
import { searchAccounts, searchOwner } from "@otter/extension-mail/ui/search/scope";
import { modeOf } from "../shell/spaces";
import type { HomeRoutes } from "./use-routes";
import type { SearchMode } from "@otter/extension-mail/ui/use-list-messages";

export function useMailSearch(
  { mailLoc, go, settings, compose }: HomeRoutes,
  accountIds: string[],
  closePeek: () => void,
) {
  const owner = searchOwner(useMailSearchProfile()?.scopeKey, accountIds);
  const [previousOwner, setPreviousOwner] = useState(owner);
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<string[]>([]);
  const focusRef = useRef<HTMLInputElement>(null);
  const [returnTo, setReturnTo] = useState<{ mailbox: string; label: string } | null>(null);
  if (owner !== previousOwner) {
    setPreviousOwner(owner);
    setQuery("");
    setScope([]);
    setReturnTo(null);
  }
  const pendingFocus = useRef<{ owner: string; frame: number } | null>(null);
  const active = mailLoc?.label === SEARCH_MAILBOX;
  const visible = active && !settings.settingsRoute && !compose.composeOpen;
  const messageOpen = !!mailLoc?.messageId;
  useLayoutEffect(
    () => () => {
      if (pendingFocus.current?.owner !== owner) return;
      cancelAnimationFrame(pendingFocus.current.frame);
      pendingFocus.current = null;
    },
    [owner],
  );
  const focus = (select = false) => {
    if (pendingFocus.current) cancelAnimationFrame(pendingFocus.current.frame);
    const frame = requestAnimationFrame(() => {
      pendingFocus.current = null;
      const input = focusRef.current;
      if (!input) return;
      input.focus();
      if (select) input.select();
      else input.setSelectionRange(input.value.length, input.value.length);
    });
    pendingFocus.current = { owner, frame };
  };
  const { openSearch, onExit, onCommit } = useHandlers({
    openSearch(text?: string) {
      closePeek();
      if (visible && text === undefined && focusRef.current) {
        focus(true);
        return;
      }
      const fromMail = mailLoc && modeOf(mailLoc.mailbox) === "mail";
      const mailbox = fromMail ? mailLoc.mailbox : accountIds[0];
      if (!mailbox) return;
      if (!active) setReturnTo({ mailbox, label: fromMail ? mailLoc.label : "INBOX" });
      if (text) track("search");
      setQuery(text ?? "");
      setScope(accountIds);
      go({ mailbox, label: SEARCH_MAILBOX, messageId: null });
      if (!text) focus();
    },
    onExit() {
      setQuery("");
      if (!active) return;
      go({
        label: returnTo && returnTo.mailbox === mailLoc?.mailbox ? returnTo.label : "INBOX",
        messageId: null,
      });
    },
    onCommit(text: string) {
      if (text.trim()) track("search");
      setQuery(text);
    },
  });
  const mode = useMemo<SearchMode | undefined>(() => {
    if (!active) return;
    return {
      query,
      accountIds: searchAccounts(accountIds, scope),
      onQueryChange: setQuery,
      onCommit,
      onExit,
      onScope: setScope,
      focusRef,
      messageOpen,
    };
  }, [active, scope, accountIds, query, onCommit, onExit, messageOpen]);
  return { mode, openSearch };
}
