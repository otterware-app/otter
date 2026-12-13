import { useMemo, useState } from "react";
import { TriangleAlertIcon } from "lucide-react";
import { PageSlot } from "@otter/extension-browser/ui/page-host";
import { chatPage, chatPageId, useBrowser } from "@otter/extension-browser/ui/store";
import { chatFileProblem, useChatFile, useChatTabMessage } from "../../client/chat-files.ts";
import { features } from "@otter/otter-web/extension-kit/features";
import { useChats, type ChatTab } from "../../client/chat-store.ts";
import { CiteSelectionButton, useCitations } from "../chat-cite";
import { FilePreview } from "@otter/otter-web/extension-kit/shell/attachment-preview";
import { MessageReader } from "@otter/extension-mail/ui/message-reader";

export function TabContent({
  chatId,
  tab,
  message,
  onClose,
  onCited,
}: {
  chatId: string;
  tab: ChatTab;
  message: ReturnType<typeof useChatTabMessage>;
  onClose: () => void;
  onCited: () => void;
}) {
  switch (tab.ref.kind) {
    case "thread":
    case "draft":
      if (message.error) return <TabProblem message={message.error.message} />;
      return message.data ? (
        <MessageReader
          accountId={tab.ref.accountId}
          messageId={message.data}
          autoFocusDraft={false}
          onDeselect={onClose}
          onAdvance={onClose}
        />
      ) : null;
    case "file":
      return <FileTab chatId={chatId} href={tab.ref.href} onCited={onCited} />;
    case "page":
      return features.browser ? <PageTab chatId={chatId} tabId={tab.id} /> : null;
  }
}

function PageTab({ chatId, tabId }: { chatId: string; tabId: string }) {
  const pageId = useBrowser((s) => chatPage(s.tabs, chatId, tabId)?.id);
  return <PageSlot tabId={pageId ?? chatPageId(chatId, tabId)} />;
}

function TabProblem({ message }: { message: string }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
      <TriangleAlertIcon className="size-5 text-muted-foreground" />
      <p className="text-sm text-muted-foreground">{message}</p>
    </div>
  );
}

function FileTab({ chatId, href, onCited }: { chatId: string; href: string; onCited: () => void }) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const citing = useCitations(chatId, onCited);
  const convo = useChats((s) => s.conversations.find((c) => c.id === chatId));
  const file = useChatFile(convo, href);
  const data = file.data;
  // Stable while the bytes are, so the preview reloads only when they change.
  const preview = useMemo(() => data && { ...data, load: async () => data.data }, [data]);
  if (file.error) return <TabProblem message={chatFileProblem(file.error, convo)} />;
  if (!preview) return null;
  return (
    <div ref={setRoot} data-cite-source className="flex min-h-0 flex-1 flex-col">
      <FilePreview file={preview} />
      <CiteSelectionButton
        root={root}
        onCite={(text, range) => citing.cite(text, range, preview.name)}
      />
      {citing.editor}
    </div>
  );
}
