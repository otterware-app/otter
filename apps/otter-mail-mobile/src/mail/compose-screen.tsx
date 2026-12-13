import { mailApi } from "@otter/client/mail/api";
import { loadMessageAttachments } from "@otter/client/mail/compose-attachments";
import { useMessage, useThread } from "@otter/client/mail/hooks";
import { mailboxPrincipal } from "@otter/contracts/mail";
import { track } from "@otter/client/usage";
import { Button } from "@otter/ui-native/components/button";
import { EmptyState } from "@otter/ui-native/components/empty-state";
import { Spinner } from "@otter/ui-native/components/spinner";
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect } from "react";
import { View } from "react-native";

import { composeMailbox, initialMessage, type ComposeRoute } from "./compose/compose-model.ts";
import { Composer } from "./compose/composer.tsx";
import { loadRecovery, useRecoveryOwner } from "./draft-recovery.ts";
import { fullMailDate } from "./format-date.ts";
import { useMailboxes } from "./mailboxes.ts";

export function ComposeScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<ComposeRoute>();
  const owner = useRecoveryOwner();
  useEffect(() => {
    // A link can put anything in `mode`: only the three kinds are counted.
    const kind =
      params.mode === "replyAll"
        ? "reply_all"
        : params.mode === "reply" || params.mode === "forward"
          ? params.mode
          : undefined;
    if (kind) track("reply_opened", { kind });
    else if (!params.mode && !params.draft && !params.recovery) track("compose_opened");
  }, [params.mode, params.draft, params.recovery]);
  const { mailboxes, isPending } = useMailboxes();
  const requested = composeMailbox(mailboxes, params.account);
  const recovery = useQuery({
    queryKey: [
      "mail:recovery",
      owner,
      params.recovery,
      requested && mailboxPrincipal(requested.account),
    ],
    enabled: Boolean(owner && params.recovery && !isPending),
    queryFn: () => loadRecovery(owner!, params.recovery!, mailboxes),
    gcTime: 0,
  });
  const recovered = recovery.data?.record;
  const mailbox = params.recovery
    ? recovered && composeMailbox(mailboxes, params.account, recovered)
    : requested;
  const accountId = mailbox?.account.id ?? null;
  const principal = mailbox && mailboxPrincipal(mailbox.account);
  const detail = useMessage(accountId, params.draft ?? params.replyTo ?? null);
  const thread = useThread(
    params.draft || recovery.data ? accountId : null,
    params.thread ?? recovery.data?.record.anchor.threadId ?? null,
  );
  const needsSetup = Boolean(
    accountId && detail.data && (params.draft || params.mode === "forward"),
  );
  const setup = useQuery({
    queryKey: [
      "mobile:compose",
      owner,
      accountId,
      principal,
      params.draft,
      params.mode,
      detail.data?.id,
    ],
    enabled: needsSetup,
    queryFn: async ({ signal }) => {
      const message = detail.data!;
      const [draft, files] = await Promise.all([
        params.draft ? mailApi.getDraftForMessage(accountId!, message.id, message.threadId) : null,
        loadMessageAttachments(accountId!, message.id, message.attachments, signal),
      ]);
      return { draft, files };
    },
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });
  if (
    isPending ||
    owner === null ||
    (params.recovery && recovery.isPending) ||
    (accountId && (params.draft || params.replyTo) && detail.isPending) ||
    (accountId && params.draft && params.thread && thread.isPending) ||
    (needsSetup && setup.isPending)
  ) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
        <Spinner />
      </View>
    );
  }
  if (
    !mailbox ||
    ((params.draft || params.replyTo) && !detail.data) ||
    setup.isError ||
    (params.recovery && !recovery.data)
  ) {
    return (
      <EmptyState
        icon="square.and.pencil"
        title="Couldn't open the composer"
        description={recovery.error?.message ?? setup.error?.message ?? detail.error?.message}
        actions={
          <Button
            title="Close"
            onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))}
          />
        }
      />
    );
  }
  const source = detail.data ?? null;
  const earlier =
    params.draft || recovery.data
      ? thread.data?.findLast((message) => !message.labelIds.includes("DRAFT"))
      : undefined;
  return (
    <Composer
      key={JSON.stringify([
        owner,
        mailbox.look.id,
        principal,
        params.recovery,
        params.draft,
        params.replyTo,
        params.mode,
      ])}
      mailboxes={mailboxes}
      initial={{
        ...initialMessage(mailbox, params, source, recovered, fullMailDate),
        owner,
        mailbox,
        mode: recovered?.mode ?? params.mode,
        restored: recovered,
        source: params.draft ? source : null,
        serverDraft: setup.data?.draft ?? undefined,
        files: recovery.data?.files ?? setup.data?.files ?? [],
      }}
      earlier={earlier}
    />
  );
}
