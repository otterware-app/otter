import type { MailAccount } from "../../client/types.ts";
import { Button } from "@otter/ui-native/components/button";
import { EmptyState } from "@otter/ui-native/components/empty-state";
import { Spinner } from "@otter/ui-native/components/spinner";
import { useRouter } from "expo-router";

import { retryNotificationTap } from "@otter/otter-mail-mobile/extension-kit/notifications/use-mail-notifications";
import { mailFailure } from "../mail-actions.tsx";
import { useScreenAction } from "../use-screen-action.ts";
import type { ThreadTarget } from "./conversation.ts";
import type { useConversation } from "./use-conversation.ts";

type State = ReturnType<typeof useConversation>;

export function ThreadPlaceholder({ target, state }: { target: ThreadTarget; state: State }) {
  const { mailbox, result } = state;
  const account = mailbox?.account;
  if (state.mailboxChanged)
    return (
      <Unavailable title="Mailbox changed" description="Open the conversation again from Mail." />
    );
  const signedOut = account?.signedOut && result.isSuccess;
  switch (target.error ?? (signedOut ? "signed-out" : undefined)) {
    case "missing-account":
      return (
        <Unavailable
          title="Mailbox unavailable"
          description="This mailbox isn't connected on this iPhone."
        />
      );
    case "signed-out":
      return <SignInRequired account={account} />;
    case "unavailable":
      return (
        <Unavailable
          title="Conversation unavailable"
          description="This conversation may have been deleted."
        />
      );
    case "failed":
      return <NotificationFailed message={target.errorMessage} />;
  }
  if (!mailbox) return <MailboxNotFound mailboxes={state.mailboxes} />;
  if (!target.thread)
    return target.message ? <Spinner /> : <Unavailable title="Conversation unavailable" />;
  return <ConversationNotLoaded state={state} />;
}

function Unavailable({ title, description }: { title: string; description?: string }) {
  const router = useRouter();
  return (
    <EmptyState
      icon="envelope"
      title={title}
      description={description}
      actions={
        <Button
          title="Back to Mail"
          onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))}
        />
      }
    />
  );
}

function SignInRequired({ account }: { account: MailAccount | undefined }) {
  const router = useRouter();
  const { description, button, href } = account
    ? {
        description: `Sign in to ${account.email} in Settings to read this conversation.`,
        button: "Mailbox settings",
        href: { pathname: "/settings/mailbox", params: { account: account.id } } as const,
      }
    : {
        description: "Sign in to this mailbox in Settings to read this conversation.",
        button: "Settings",
        href: "/settings" as const,
      };
  return (
    <EmptyState
      icon="envelope"
      title="Sign in required"
      description={description}
      actions={<Button title={button} onPress={() => router.push(href, { withAnchor: true })} />}
    />
  );
}

function TryAgain({
  title,
  description,
  onRetry,
}: {
  title: string;
  description?: string;
  onRetry: () => void;
}) {
  return (
    <EmptyState
      icon="envelope"
      title={title}
      description={description}
      actions={<Button title="Try again" onPress={onRetry} />}
    />
  );
}

function NotificationFailed({ message }: { message?: string }) {
  const { busy, run } = useScreenAction();
  if (busy) return <Spinner />;
  const retry = () =>
    void run("retry", async () => {
      await retryNotificationTap();
    }).catch(mailFailure);
  return <TryAgain title="Couldn't load conversation" description={message} onRetry={retry} />;
}

function MailboxNotFound({ mailboxes }: Pick<State, "mailboxes">) {
  if (mailboxes.isPending || mailboxes.isFetching) return <Spinner />;
  return (
    <TryAgain
      title="Mailbox unavailable"
      description="This mailbox isn't available right now."
      onRetry={() => void mailboxes.refetch()}
    />
  );
}

function ConversationNotLoaded({ state: { result, waiting } }: { state: State }) {
  if (result.isPending || result.isFetching || (!result.isError && waiting)) return <Spinner />;
  return (
    <TryAgain
      title={result.isError ? "Couldn't load conversation" : "Conversation unavailable"}
      description={result.error?.message}
      onRetry={() => void result.refetch()}
    />
  );
}
