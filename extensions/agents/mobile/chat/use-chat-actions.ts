import { addCitation } from "../../client/chat-cite.ts";
import { isChatFileLink } from "../../client/chat-links.ts";
import { forkChat, openChatTab, useChats } from "../../client/chat-store.ts";
import { host } from "@otter/client/host";
import * as Linking from "expo-linking";
import { router } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { useCallback, useRef, type ComponentRef, type RefObject } from "react";
import type { TextInput } from "react-native";

import { useScreenFocus } from "@otter/otter-agents-mobile/extension-kit/frame/use-screen-focus";
import { openInMail } from "./open-in-mail.ts";

const hostOf = (url: string) => /^https?:\/\/(?:www\.)?([^/:?#]+)/i.exec(url)?.[1] ?? url;

export function useChatActions(
  id: string,
  composer: RefObject<ComponentRef<typeof TextInput> | null>,
  endFind: () => void,
) {
  const focus = useScreenFocus();
  const open = useCallback(
    async (href: string) => {
      const session = focus.current;
      if (!session) return;
      try {
        if (/^https?:/i.test(href)) {
          openChatTab(id, { kind: "page", url: href }, hostOf(href));
          if ((await openInMail(href)) || session.aborted) return;
          await WebBrowser.openBrowserAsync(href, {
            presentationStyle: WebBrowser.WebBrowserPresentationStyle.PAGE_SHEET,
          });
        } else if (isChatFileLink(href)) {
          const path = decodeURI(href);
          openChatTab(id, { kind: "file", href: path }, path.split("/").pop() || path);
          router.push({ pathname: "/agents/[id]/file", params: { id, path } });
        } else await Linking.openURL(href);
      } catch {
        if (!session.aborted) host().notice({ tone: "error", title: "Couldn't open the link" });
      }
    },
    [id, focus],
  );

  const forking = useRef(false);
  const fork = useCallback(
    async (turnId: string) => {
      const session = focus.current;
      if (!session || forking.current) return;
      forking.current = true;
      try {
        const forked = await forkChat(id, turnId);
        if (forked && !session.aborted)
          router.replace({ pathname: "/agents/[id]", params: { id: forked } });
      } catch {
        if (!session.aborted) host().notice({ tone: "error", title: "Couldn't fork the chat" });
      } finally {
        forking.current = false;
      }
    },
    [id, focus],
  );

  const quote = useCallback(
    (quoted: string, source?: string) => {
      if (!focus.current || !quoted) return;
      const citations = useChats.getState().citations[id];
      if (!citations?.some((citation) => citation.text === quoted)) addCitation(id, quoted, source);
      endFind();
      composer.current?.focus();
    },
    [id, focus, endFind, composer],
  );
  return { open, fork, quote };
}
