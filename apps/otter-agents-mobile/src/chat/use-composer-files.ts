import { useChatAttachments } from "@otter/client/agents/chat-attachments";
import { host } from "@otter/client/host";
import { useState } from "react";

import { useScreenFocus } from "../frame/use-screen-focus.ts";
import { phoneFiles, type PhoneFile } from "./attachment-files.ts";
import { composerIntake } from "./composer-intake.ts";

export function useComposerFiles() {
  const focus = useScreenFocus();
  const files = useChatAttachments(phoneFiles);
  const [intake] = useState(() =>
    composerIntake({
      add: files.add,
      discard: (file) => phoneFiles.discard?.(file),
      fail: (title) => host().notice({ tone: "error", title }),
    }),
  );
  const attach = (pick: () => Promise<PhoneFile[]>) => () => {
    const session = focus.current;
    if (session) void intake.pick(session, pick);
  };

  return {
    attach,
    count: files.count,
    items: files.items,
    remove: files.remove,
    take: () => (intake.busy() ? null : files.take()),
    paste: {
      onPasteStart: () => intake.pasteStart(focus.current),
      onPasteImage: ({ nativeEvent }: { nativeEvent: PhoneFile }) => intake.pasteImage(nativeEvent),
      onPasteFailed: ({ nativeEvent }: { nativeEvent: { message: string } }) =>
        intake.pasteFailed(nativeEvent.message),
      onPasteEnd: intake.pasteEnd,
    },
  };
}

export type ComposerFiles = ReturnType<typeof useComposerFiles>;
