import { useQueryClient } from "@tanstack/react-query";
import { messagesQuery, useLabels, useCombinedCounts } from "../client/hooks.ts";
import {
  CUSTOM_MAILBOX_FOLDERS,
  customFolderRules,
  type CustomMember,
} from "../client/custom-mailboxes.ts";
import { useCapabilities } from "../client/capabilities.ts";
import { foldersOf, useSidebarLayout } from "@otter/otter-web/extension-kit/shell/sidebar-layout";
import { FolderList } from "./accounts/folder-list";
import { accountFolders, combinedFolders, type FolderSelection } from "./accounts/folders";
import { LabelTree } from "./accounts/label-tree";

export function CustomMailboxFolders({
  id,
  name,
  members,
  ...selection
}: FolderSelection & {
  id: string;
  name: string;
  members: CustomMember[];
}) {
  const layout = useSidebarLayout();
  const counts = useCombinedCounts(
    CUSTOM_MAILBOX_FOLDERS.map((folder) => customFolderRules(members, folder)),
  );
  return (
    <FolderList
      key={id}
      mailbox={{ source: "custom", id, name }}
      folders={combinedFolders(members, counts, foldersOf(layout, id), selection.selectedLabelId)}
      badge={layout.badge}
      {...selection}
    />
  );
}

export function MailboxFolders({
  mailboxId,
  alias,
  name,
  ...selection
}: FolderSelection & {
  mailboxId: string;
  alias?: string;
  name: string;
}) {
  const qc = useQueryClient();
  const { data: labels = [] } = useLabels(mailboxId, alias);
  const capabilities = useCapabilities(mailboxId);
  const layout = useSidebarLayout();
  const id = alias ?? mailboxId;

  return (
    <>
      <FolderList
        key={id}
        mailbox={{ source: alias ? "alias" : "account", id, name }}
        folders={accountFolders(
          labels,
          capabilities,
          foldersOf(layout, id),
          selection.selectedLabelId,
        )}
        badge={layout.badge}
        prefetch={(labelId) =>
          void qc.prefetchInfiniteQuery(messagesQuery(mailboxId, labelId, alias))
        }
        {...selection}
      />
      {!alias ? (
        <LabelTree
          key={`labels:${mailboxId}`}
          mailboxId={mailboxId}
          capabilities={capabilities}
          badge={layout.badge}
          labels={labels}
          {...selection}
        />
      ) : null}
    </>
  );
}
