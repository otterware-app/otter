import { Button } from "@otter/ui-native/components/button";
import { EmptyState } from "@otter/ui-native/components/empty-state";
import { Spinner } from "@otter/ui-native/components/spinner";
import { useRouter } from "expo-router";

import { retryNotificationTap } from "@otter/otter-mail-mobile/extension-kit/notifications/use-mail-notifications";
import { mailFailure } from "../mail-actions.tsx";
import { useScreenAction } from "../use-screen-action.ts";
import type { ThreadTarget } from "./conversation.ts";
import type { useConversation } from "./use-conversation.ts";

export function ThreadPlaceholder({
  target,
  state,
}: {
  target: ThreadTarget;
  state: ReturnType<typeof useConversation>;
}) {
  const { mailbox, mailboxes, result, waiting } = state;
  const account = mailbox?.account;
  const router = useRouter();
  const { busy, run } = useScreenAction();
  const back = (
    <Button
      title="Back to Mail"
      onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))}
    />
  );

  if (state.mailboxChanged)
    return (
      <EmptyState
        icon="envelope"
        title="Mailbox changed"
        description="Open the conversation again from Mail."
        actions={back}
      />
    );
  if (target.error === "missing-account")
    return (
      <EmptyState
        icon="envelope"
        title="Mailbox unavailable"
        description="This mailbox isn't connected on this iPhone."
        actions={back}
      />
    );
  if (target.error === "signed-out" || (!target.error && account?.signedOut && result.isSuccess)) {
    const settings = () =>
      router.push(
        account ? { pathname: "/settings/mailbox", params: { account: account.id } } : "/settings",
        { withAnchor: true },
      );
    return (
      <EmptyState
        icon="envelope"
        title="Sign in required"
        description={
          account
            ? `Sign in to ${account.email} in Settings to read this conversation.`
            : "Sign in to this mailbox in Settings to read this conversation."
        }
        actions={<Button title={account ? "Mailbox settings" : "Settings"} onPress={settings} />}
      />
    );
  }
  if (target.error === "unavailable")
    return (
      <EmptyState
        icon="envelope"
        title="Conversation unavailable"
        description="This conversation may have been deleted."
        actions={back}
      />
    );
  if (target.error === "failed") {
    const retry = () =>
      void run("retry", async () => {
        await retryNotificationTap();
      }).catch(mailFailure);
    return busy ? (
      <Spinner />
    ) : (
      <EmptyState
        icon="envelope"
        title="Couldn't load conversation"
        description={target.errorMessage}
        actions={<Button title="Try again" onPress={retry} />}
      />
    );
  }
  if (!mailbox)
    return mailboxes.isPending || mailboxes.isFetching ? (
      <Spinner />
    ) : (
      <EmptyState
        icon="envelope"
        title="Mailbox unavailable"
        description="This mailbox isn't available right now."
        actions={<Button title="Try again" onPress={() => void mailboxes.refetch()} />}
      />
    );
  if (!target.thread)
    return target.message ? (
      <Spinner />
    ) : (
      <EmptyState icon="envelope" title="Conversation unavailable" actions={back} />
    );
  if (result.isPending || result.isFetching || (!result.isError && waiting)) return <Spinner />;
  return (
    <EmptyState
      icon="envelope"
      title={result.isError ? "Couldn't load conversation" : "Conversation unavailable"}
      description={result.error?.message}
      actions={<Button title="Try again" onPress={() => void result.refetch()} />}
    />
  );
}
