import { mailApi } from "../../client/api.ts";
import { loadMessageAttachments } from "../../client/compose-attachments.ts";
import { useMessage, useThread } from "../../client/hooks.ts";
import type { MessageDetail, MessageSummary } from "../../client/types.ts";
import { mailboxPrincipal } from "@otter/contracts/mail";
import { useQuery } from "@tanstack/react-query";

import { loadRecovery, useRecoveryOwner, type RecoveryDraft } from "../draft-recovery.ts";
import { fullMailDate } from "../format-date.ts";
import { useMailboxes, type Mailbox } from "../mailboxes.ts";
import { composeMailbox, initialMessage, type ComposeRoute } from "./compose-model.ts";
import type { ComposeDraft } from "./use-compose-draft.ts";

type ComposeStart =
  | { status: "loading" }
  | { status: "failed"; reason?: string }
  | {
      status: "ready";
      key: string;
      mailboxes: Mailbox[];
      initial: ComposeDraft;
      earlier?: MessageSummary;
    };

const principalOf = (mailbox: Mailbox | undefined) => mailbox && mailboxPrincipal(mailbox.account);

function useSourceMessage(accountId: string | null, { draft, replyTo }: ComposeRoute) {
  const { data, error, isPending } = useMessage(accountId, draft ?? replyTo ?? null);
  const wanted = Boolean(draft || replyTo);
  return {
    data,
    error,
    waiting: Boolean(accountId) && wanted && isPending,
    missing: wanted && !data,
  };
}

function useSavedDraftAndFiles(
  owner: string | null,
  mailbox: Mailbox | undefined,
  { draft, mode }: ComposeRoute,
  message: MessageDetail | null | undefined,
) {
  const accountId = mailbox?.account.id ?? null;
  const needed = Boolean(accountId && message && (draft || mode === "forward"));
  const { data, error, isError, isPending } = useQuery({
    queryKey: ["mobile:compose", owner, accountId, principalOf(mailbox), draft, mode, message?.id],
    enabled: needed,
    queryFn: async ({ signal }) => {
      const { id, attachments } = message!;
      const [savedDraft, files] = await Promise.all([
        draft ? mailApi.getDraftForMessage(accountId!, id) : null,
        loadMessageAttachments(accountId!, id, attachments, signal),
      ]);
      return { draft: savedDraft, files };
    },
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });
  return { data, error, isError, waiting: needed && isPending };
}

function useComposeMailbox(owner: string | null, params: ComposeRoute) {
  const { mailboxes, isPending } = useMailboxes();
  const requested = composeMailbox(mailboxes, params.account);
  const id = params.recovery;
  const recovery = useQuery({
    queryKey: ["mail:recovery", owner, id, principalOf(requested)],
    enabled: Boolean(owner && id && !isPending),
    queryFn: () => loadRecovery(owner!, id!, mailboxes),
    gcTime: 0,
  });
  const recovered = recovery.data?.record;
  const recoveredMailbox = recovered && composeMailbox(mailboxes, params.account, recovered);
  return {
    mailboxes,
    mailbox: id ? recoveredMailbox : requested,
    recovery,
    unrecovered: !!id && !recovery.data,
    waiting: isPending || (!!id && recovery.isPending),
  };
}

function useEarlierMessage(
  accountId: string | null,
  { draft, thread }: ComposeRoute,
  recovered: RecoveryDraft | undefined,
) {
  const continuesDraft = Boolean(draft || recovered);
  const { data, isPending } = useThread(
    continuesDraft ? accountId : null,
    thread ?? recovered?.anchor.threadId ?? null,
  );
  const sent = data?.findLast((message) => !message.labelIds.includes("DRAFT"));
  return {
    message: continuesDraft ? sent : undefined,
    waiting: [accountId, draft, thread].every(Boolean) && isPending,
  };
}

function startingDraft(
  owner: string,
  mailbox: Mailbox,
  params: ComposeRoute,
  source: MessageDetail | null,
  recovery: Awaited<ReturnType<typeof loadRecovery>> | undefined,
  saved: ReturnType<typeof useSavedDraftAndFiles>["data"],
): ComposeDraft {
  const restored = recovery?.record;
  return {
    ...initialMessage(mailbox, params, source, restored, fullMailDate),
    owner,
    mailbox,
    mode: restored?.mode ?? params.mode,
    restored,
    source: params.draft ? source : null,
    serverDraft: saved?.draft ?? undefined,
    files: recovery?.files ?? saved?.files ?? [],
  };
}

export function useComposeStart(params: ComposeRoute): ComposeStart {
  const owner = useRecoveryOwner();
  const { mailboxes, mailbox, recovery, unrecovered, waiting } = useComposeMailbox(owner, params);
  const accountId = mailbox?.account.id ?? null;
  const source = useSourceMessage(accountId, params);
  const earlier = useEarlierMessage(accountId, params, recovery.data?.record);
  const setup = useSavedDraftAndFiles(owner, mailbox, params, source.data);

  const loading = waiting || source.waiting || earlier.waiting || setup.waiting;
  if (owner === null || loading) return { status: "loading" };
  if (!mailbox || source.missing || setup.isError || unrecovered) {
    const error = recovery.error ?? setup.error ?? source.error;
    return { status: "failed", reason: error?.message };
  }

  const { recovery: recoveryId, draft, replyTo, mode } = params;
  const identity = [owner, mailbox.look.id, principalOf(mailbox), recoveryId, draft, replyTo, mode];
  return {
    status: "ready",
    key: JSON.stringify(identity),
    mailboxes,
    initial: startingDraft(owner, mailbox, params, source.data ?? null, recovery.data, setup.data),
    earlier: earlier.message,
  };
}
