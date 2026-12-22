import { draftRecipients, senderFirstName, senderLabel } from "../client/address.ts";
import type { MessageSummary } from "../client/types.ts";
import { UNREAD_STYLE_KEY, unreadStyle, type UnreadStyle } from "../client/unread-style.ts";
import { Icon } from "@otter/ui-native/components/icon";
import { SwipeRow, type SwipeAction } from "@otter/ui-native/components/swipe-row";
import { Text } from "@otter/ui-native/components/text";
import { alpha, useTheme } from "@otter/ui-native/theme";
import { Link, useRouter } from "expo-router";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { HeldRow } from "@otter/otter-mail-mobile/extension-kit/frame/held-row";
import {
  mailHref,
  opensInCompose,
  type ThreadRoute,
} from "@otter/otter-mail-mobile/extension-kit/frame/navigation";
import { usePreference } from "@otter/otter-mail-mobile/extension-kit/settings/preferences";
import { CodeCard } from "./code-card.tsx";
import { decodeEntities } from "./compose-text.ts";
import { shortMailDate } from "./format-date.ts";
import { SenderAvatar } from "./sender-avatar.tsx";
import { useVerificationCode } from "./verification-code.ts";

type UnreadLook = {
  marker: "dot" | "bar" | null;
  weight: "semibold" | "bold";
  subjectColor?: "primary";
  time: { color: "primary" | "foreground"; weight: "medium" | "semibold" | "bold" };
  mutesRead: boolean;
  readShade: number;
};

const UNREAD_LOOKS: Record<UnreadStyle, UnreadLook> = {
  dot: {
    marker: "dot",
    weight: "semibold",
    time: { color: "primary", weight: "medium" },
    mutesRead: true,
    readShade: 0,
  },
  bar: {
    marker: "bar",
    weight: "semibold",
    time: { color: "foreground", weight: "semibold" },
    mutesRead: true,
    readShade: 0,
  },
  color: {
    marker: "dot",
    weight: "semibold",
    subjectColor: "primary",
    time: { color: "primary", weight: "semibold" },
    mutesRead: false,
    readShade: 0,
  },
  shade: {
    marker: null,
    weight: "bold",
    time: { color: "foreground", weight: "bold" },
    mutesRead: false,
    readShade: 0.05,
  },
};

const READ_TIME = { color: "mutedForeground", weight: "regular" } as const;
const SELECTED_SHADE = 0.14;

function rowLook(style: UnreadStyle, unread: boolean, draft: boolean) {
  const look = UNREAD_LOOKS[style];
  const marked = unread && !draft;
  const muted = !unread && look.mutesRead;
  return {
    marker: marked ? look.marker : null,
    sender: {
      weight: unread ? look.weight : "regular",
      color: muted ? "mutedForeground" : "foreground",
    },
    subject: {
      weight: marked ? look.weight : "regular",
      color: marked ? look.subjectColor : undefined,
    },
    dimsSubject: muted,
    time: marked ? look.time : READ_TIME,
    shade: unread ? 0 : look.readShade,
  } as const;
}

type Writer = { name: string; email: string };

function draftTitle(to: string) {
  const { label } = draftRecipients(to);
  return label ? "Draft to " + label : "Draft";
}

function writersTitle(writers: Writer[], own: string[] = []) {
  const isMine = (email: string) =>
    own.some((address) => address.toLowerCase() === email.toLowerCase());
  if (writers.length === 1) {
    const [{ name, email }] = writers;
    return isMine(email) ? "me" : senderLabel(name, email);
  }
  const names = writers.map(({ name, email }) =>
    isMine(email) ? "me" : senderFirstName(name, email),
  );
  const distinct = [...new Set(names)];
  const firstAndLatest = distinct.length > 3 ? [distinct[0], "…", ...distinct.slice(-2)] : distinct;
  return firstAndLatest.join(", ");
}

function writersOf(message: MessageSummary): Writer[] {
  return message.threadSenders?.length
    ? message.threadSenders
    : [{ email: message.fromEmail, name: message.fromName }];
}

function rowText(message: MessageSummary, unread: boolean, draft: boolean, own?: string[]) {
  const writers = writersOf(message);
  const from = draft ? draftTitle(message.to) : writersTitle(writers, own);
  const subject = message.subject || "(No subject)";
  const snippet = decodeEntities(message.snippet);
  return {
    from,
    subject,
    snippet,
    lastWriter: writers.at(-1)!,
    spoken: [unread ? "Unread" : "", from, subject, snippet].filter(Boolean).join(", "),
  };
}

type RowProps = {
  message: MessageSummary;
  account: string;
  label: string;
  own?: string[];
  codeAccount?: string;
  trashCode?: () => void;
  flagged?: boolean;
  fullWidth?: boolean;
  selected?: boolean;
  onSelect?: () => void;
  leading?: SwipeAction;
  trailing?: SwipeAction;
  /** What touching and holding it offers: `Link.Menu`s. */
  menu?: ReactNode;
  /** Where it opens: over the mail, or in Search's own stack. */
  route?: ThreadRoute;
  /** In a custom mailbox: the mailbox the conversation is in, by its color. */
  mailbox?: { name: string; color: string };
};

/** `codeAccount`: the row may show a sign-in code from its message, read from that account. */
export function MailRow(props: RowProps) {
  return props.codeAccount ? (
    <RowWithCode {...props} codeAccount={props.codeAccount} />
  ) : (
    <Row {...props} code={null} />
  );
}

function RowWithCode(props: RowProps & { codeAccount: string }) {
  const code = useVerificationCode(props.codeAccount, props.message);
  return <Row {...props} code={code || null} />;
}

function Row({
  message,
  account,
  label,
  own,
  code,
  trashCode,
  flagged,
  fullWidth,
  selected,
  onSelect,
  leading,
  trailing,
  menu,
  route,
  mailbox,
}: RowProps & { code: string | null }) {
  const theme = useTheme();
  const router = useRouter();
  const unread = message.threadUnread ?? message.unread;
  const draft = message.labelIds.includes("DRAFT") && label === "DRAFT";
  const look = rowLook(unreadStyle(usePreference(UNREAD_STYLE_KEY)), unread, draft);
  const text = rowText(message, unread, draft, own);
  const selecting = selected !== undefined;
  const href = mailHref(account, label, message, route);
  const zoomWouldBlankSheet = route !== undefined;
  const swipes = [leading, trailing].flatMap((action) =>
    action ? [{ name: action.title, run: action.onPerform }] : [],
  );
  const content = (
    <>
      {selecting && (
        <View style={styles.select}>
          <Icon
            name={selected ? "checkmark.circle.fill" : "circle"}
            size={20}
            color={selected ? "primary" : "mutedForeground"}
          />
        </View>
      )}
      <RowLines
        message={message}
        account={account}
        draft={draft}
        look={look}
        text={text}
        showsSnippet={!code}
        flagged={flagged}
        mailbox={mailbox}
      />
    </>
  );

  return (
    <SwipeRow
      item={draft ? message.id : message.threadId}
      square={fullWidth}
      leading={selecting ? undefined : leading}
      trailing={selecting ? undefined : trailing}
    >
      <View
        style={[
          fullWidth && styles.fullWidth,
          { backgroundColor: theme.colors.canvas, borderBottomColor: theme.colors.border },
        ]}
      >
        <RowBackground
          fullWidth={fullWidth}
          shade={selected ? SELECTED_SHADE : look.shade}
          bar={look.marker === "bar"}
        />
        {selecting ? (
          <RowButton label={text.spoken} selected={selected} onPress={onSelect}>
            {content}
          </RowButton>
        ) : (
          <HeldRow label={text.spoken} open={() => router.push(href)} actions={swipes}>
            <Link href={href} asChild>
              <Link.Trigger withAppleZoom={!zoomWouldBlankSheet && !opensInCompose(label, message)}>
                <RowButton>{content}</RowButton>
              </Link.Trigger>
              {menu}
            </Link>
          </HeldRow>
        )}
        {code ? (
          <View style={[styles.code, selecting && styles.codeSelecting]}>
            <CodeCard key={code} code={code} onTrash={trashCode} />
          </View>
        ) : null}
      </View>
    </SwipeRow>
  );
}

function RowLines({
  message,
  account,
  draft,
  look,
  text,
  showsSnippet,
  flagged,
  mailbox,
}: Pick<RowProps, "message" | "account" | "flagged" | "mailbox"> & {
  draft: boolean;
  look: ReturnType<typeof rowLook>;
  text: ReturnType<typeof rowText>;
  showsSnippet: boolean;
}) {
  const theme = useTheme();
  return (
    <View style={styles.lines}>
      <View style={styles.top}>
        <View style={styles.avatar}>
          {look.marker === "dot" && (
            <View style={[styles.dot, { backgroundColor: theme.colors.primary }]} />
          )}
          {draft ? (
            <View style={[styles.draft, { backgroundColor: alpha(theme.colors.foreground, 0.06) }]}>
              <Icon name="square.and.pencil" size={11} color="mutedForeground" />
            </View>
          ) : (
            <SenderAvatar
              account={message.accountId ?? account}
              email={text.lastWriter.email}
              name={text.lastWriter.name}
              size={AVATAR}
            />
          )}
        </View>
        <Text style={styles.sender} size="sm" {...look.sender} numberOfLines={1}>
          {text.from}
        </Text>
        <RowMarks message={message} flagged={flagged} mailbox={mailbox} />
        <Text size="body" {...look.time} tabular>
          {shortMailDate(message.date)}
        </Text>
      </View>
      <Text
        size="base"
        {...look.subject}
        style={look.dimsSubject && { color: alpha(theme.colors.foreground, 0.7) }}
        numberOfLines={1}
      >
        {text.subject}
      </Text>
      {showsSnippet && text.snippet ? (
        <Text size="sm" color="mutedForeground" numberOfLines={1}>
          {text.snippet}
        </Text>
      ) : null}
    </View>
  );
}

function RowMarks({
  message,
  flagged,
  mailbox,
}: Pick<RowProps, "message" | "flagged" | "mailbox">) {
  const { threadCount = 0 } = message;
  return (
    <>
      {(message.threadStarred ?? message.starred) && (
        <Icon name={flagged ? "flag.fill" : "star.fill"} size={11} />
      )}
      {message.hasAttachments && <Icon name="paperclip" size={11} color="mutedForeground" />}
      {threadCount > 1 && (
        <Text size="body" color="mutedForeground" tabular>
          {threadCount}
        </Text>
      )}
      {mailbox ? (
        <View
          accessibilityLabel={`In ${mailbox.name}`}
          style={[styles.mailbox, { backgroundColor: mailbox.color }]}
        />
      ) : null}
    </>
  );
}

function RowBackground({
  fullWidth,
  shade,
  bar,
}: {
  fullWidth?: boolean;
  shade: number;
  bar: boolean;
}) {
  const theme = useTheme();
  return (
    <>
      <View
        pointerEvents="none"
        style={[
          styles.rowShade,
          fullWidth && styles.fullShade,
          { backgroundColor: alpha(theme.colors.foreground, shade) },
        ]}
      />
      {bar && (
        <View
          pointerEvents="none"
          style={[styles.bar, { backgroundColor: theme.colors.primary }]}
        />
      )}
    </>
  );
}

/** The row's press, from a `Link.Trigger` (which hands it `onPress`) or while selecting. */
function RowButton({
  label,
  selected,
  onPress,
  children,
}: {
  label?: string;
  selected?: boolean;
  onPress?: () => void;
  children: ReactNode;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={selected === undefined ? undefined : { selected }}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && { opacity: 0.65 }]}
    >
      {children}
    </Pressable>
  );
}

const AVATAR = 20;

const styles = StyleSheet.create({
  row: { flexDirection: "row", gap: 12, paddingLeft: 24, paddingRight: 16, paddingVertical: 10 },
  code: { marginLeft: 24, marginRight: 16, marginBottom: 10 },
  codeSelecting: { marginLeft: 60 },
  fullWidth: { borderBottomWidth: StyleSheet.hairlineWidth },
  rowShade: { position: "absolute", left: 4, right: 4, top: 1, bottom: 1, borderRadius: 8 },
  fullShade: { ...StyleSheet.absoluteFill, borderRadius: 0 },
  avatar: { width: AVATAR, height: AVATAR },
  dot: {
    position: "absolute",
    top: AVATAR / 2 - 4,
    left: -16,
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  bar: { position: "absolute", left: 10, top: 12, bottom: 12, width: 3, borderRadius: 1.5 },
  draft: {
    width: AVATAR,
    height: AVATAR,
    borderRadius: 5,
    alignItems: "center",
    justifyContent: "center",
  },
  select: { width: 24, alignItems: "center", justifyContent: "center" },
  lines: { flex: 1, gap: 3 },
  top: { flexDirection: "row", alignItems: "center", gap: 6 },
  sender: { flex: 1 },
  mailbox: { width: 7, height: 7, borderRadius: 4 },
});
