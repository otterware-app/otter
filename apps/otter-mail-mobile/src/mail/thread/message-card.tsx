import { parseAddressEntry, splitAddressList } from "@otter/client/mail/address";
import { formatFullDate } from "@otter/client/mail/format";
import { useMessage } from "@otter/client/mail/hooks";
import { ownAddress } from "@otter/client/mail/send-from";
import type { MailAccount, MessageSummary } from "@otter/client/mail/types";
import { AgentMark } from "@otter/ui-native/components/agent-mark";
import { Button } from "@otter/ui-native/components/button";
import { Spinner } from "@otter/ui-native/components/spinner";
import { Text } from "@otter/ui-native/components/text";
import { useEffect, useState } from "react";
import { LayoutAnimation, Pressable, StyleSheet, View } from "react-native";

import { decodeEntities } from "../compose-text.ts";
import { shortMailDate } from "../format-date.ts";
import { mailPointer, sendToAgent } from "../send-to-agent.ts";
import { SenderAvatar } from "../sender-avatar.tsx";
import type { Mailbox } from "../mailboxes.ts";
import { MessageContent } from "./message-content.tsx";
import { MessageFiles, useMessageFiles } from "./message-files.tsx";
import { useMessageMenu } from "./use-message-menu.ts";
import type { Compose } from "./use-thread-actions.ts";

type MessageProps = {
  message: MessageSummary;
  mailbox: Mailbox;
  agents: boolean;
  fullWidth: boolean;
  onCompose: Compose;
};

export function MessageCard({ latest, ...props }: MessageProps & { latest: boolean }) {
  const [opened, setOpened] = useState<boolean>();
  const expanded = opened ?? latest;
  function toggle() {
    LayoutAnimation.configureNext(LayoutAnimation.create(200, "easeInEaseOut", "opacity"));
    setOpened(!expanded);
  }
  return (
    <View style={styles.message}>
      {expanded ? (
        <MessageBody {...props} toggle={toggle} />
      ) : (
        <MessageHeader account={props.mailbox.account} message={props.message} onPress={toggle} />
      )}
    </View>
  );
}

function MessageHeader({
  account,
  message,
  to,
  onPress,
  onMenu,
}: {
  account: MailAccount;
  message: MessageSummary;
  to?: string;
  onPress: () => void;
  onMenu?: () => void;
}) {
  const name = message.fromName || message.fromEmail;
  const sender = ownAddress(account, message.fromEmail) ? "Me" : name;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${sender}, ${formatFullDate(message.date)}${to ? `, to ${to}` : ""}`}
      accessibilityState={{ expanded: to !== undefined }}
      accessibilityActions={onMenu ? [{ name: "actions", label: "Message actions" }] : undefined}
      onAccessibilityAction={onMenu}
      onPress={onPress}
      onLongPress={onMenu}
      style={styles.sender}
    >
      <SenderAvatar account={account.id} email={message.fromEmail} name={name} size={34} />
      <View style={{ flex: 1, gap: 2 }}>
        <View style={styles.senderTitle}>
          <Text weight="semibold" size="md" numberOfLines={1} style={{ flex: 1 }}>
            {sender}
          </Text>
          <Text size="body" color="mutedForeground" tabular>
            {shortMailDate(message.date)}
          </Text>
        </View>
        <Text color="mutedForeground" size="md" numberOfLines={1}>
          {to === undefined ? decodeEntities(message.snippet) : to ? `to ${to}` : ""}
        </Text>
      </View>
    </Pressable>
  );
}

function MessageBody({
  message,
  mailbox,
  agents,
  fullWidth,
  onCompose,
  toggle,
}: MessageProps & { toggle: () => void }) {
  const { id: account, email } = mailbox.account;
  const detail = useMessage(account, message.id);
  const loading = detail.isPending || (detail.isError && detail.isFetching);
  const slow = useLasted(loading, SLOW_LOAD_MS);
  const menu = useMessageMenu(mailbox, message, detail.data, agents, onCompose);
  const { files, images } = useMessageFiles(account, message.id, detail.data);
  const recipients = splitAddressList(detail.data?.to ?? message.to).map(parseAddressEntry);
  const to = recipients
    .map((recipient) =>
      ownAddress(mailbox.account, recipient.email) ? "me" : recipient.name || recipient.email,
    )
    .join(", ");
  const header = (
    <MessageHeader
      account={mailbox.account}
      message={message}
      to={to}
      onPress={message.labelIds.includes("DRAFT") ? () => onCompose("draft", message) : toggle}
      onMenu={menu.open}
    />
  );
  if (loading)
    return (
      <View>
        {header}
        <Spinner />
        {slow && (
          <Text size="body" color="mutedForeground" style={styles.slow}>
            Taking longer than usual…
          </Text>
        )}
      </View>
    );
  if (detail.isError)
    return (
      <View>
        {header}
        <Button
          title="Retry loading message"
          variant="ghost"
          onPress={() => void detail.refetch()}
        />
      </View>
    );
  if (!detail.data)
    return (
      <View>
        {header}
        <Text size="body" color="mutedForeground" style={{ paddingHorizontal: 20 }}>
          This message is no longer in the mailbox.
        </Text>
      </View>
    );
  const body = detail.data;
  return (
    <View>
      {header}
      {menu.showAddress && (
        <View style={{ paddingBottom: 8, paddingHorizontal: 20, gap: 4 }}>
          <Text size="sm" selectable>
            From {body.fromEmail}
          </Text>
          <Text size="sm" selectable>
            To {body.to}
          </Text>
          {body.cc ? (
            <Text size="sm" selectable>
              Cc {body.cc}
            </Text>
          ) : null}
          {body.bcc ? (
            <Text size="sm" selectable>
              Bcc {body.bcc}
            </Text>
          ) : null}
        </View>
      )}
      <MessageContent
        body={body}
        onLink={menu.openLink}
        images={images}
        fullWidth={fullWidth}
        translationOpen={menu.translationOpen}
        onDismiss={menu.dismissTranslation}
        sourceText={menu.sourceText}
        onSelection={agents ? menu.onSelection : undefined}
      />
      {menu.selection && agents ? (
        <Button
          title="Send selection to agent"
          icon={selectionIcon}
          size="sm"
          variant="ghost"
          onPress={() => sendToAgent([mailPointer(email, message, menu.selection)])}
        />
      ) : null}
      {files.length ? <MessageFiles accountId={account} messageId={body.id} files={files} /> : null}
    </View>
  );
}

const SLOW_LOAD_MS = 8_000;

/** Whether `active` has held for `ms`. */
function useLasted(active: boolean, ms: number): boolean {
  const [lasted, setLasted] = useState(false);
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => setLasted(true), ms);
    return () => {
      clearTimeout(timer);
      setLasted(false);
    };
  }, [active, ms]);
  return active && lasted;
}

function selectionIcon(color: string, size: number) {
  return <AgentMark size={size} color={color} />;
}

const styles = StyleSheet.create({
  message: { marginBottom: 12 },
  sender: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    paddingHorizontal: 20,
  },
  senderTitle: { flexDirection: "row", alignItems: "baseline", gap: 7 },
  slow: { marginTop: 8, paddingHorizontal: 20, textAlign: "center" },
});
