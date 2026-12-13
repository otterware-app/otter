import { getAccountDisplayName } from "@otter/client/account-style";
import { capabilitiesOf } from "@otter/extension-mail/client/capabilities";
import {
  CUSTOM_MAILBOX_FOLDERS,
  customFolderRules,
  memberName,
} from "@otter/extension-mail/client/custom-mailboxes";
import {
  syncLabel,
  useCombinedCounts,
  useLabels,
  useSyncStatus,
} from "@otter/extension-mail/client/hooks";
import { ALL_MAIL_LABEL_ID, folderName } from "@otter/extension-mail/client/label-names";
import type { MailAccount, MailLabel, MessageSummary } from "@otter/extension-mail/client/types";
import {
  DockPill,
  FLOATING_BAR_TUCKED_HEIGHT,
  FLOATING_PILL_HEIGHT,
  FloatingBar,
} from "@otter/ui-native/components/floating-bar";
import { Glass, GlassGroup } from "@otter/ui-native/components/glass";
import { GlassCard, GlassCardRow, GlassPopover } from "@otter/ui-native/components/glass-popover";
import { Icon, type IconName } from "@otter/ui-native/components/icon";
import { MenuButton, type MenuAction } from "@otter/ui-native/components/menu-button";
import { Text } from "@otter/ui-native/components/text";
import { haptics } from "@otter/ui-native/haptics";
import { alpha, useTheme } from "@otter/ui-native/theme";
import type { ReactNode } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { isCustomBox, type CustomBox, type Mailbox } from "@otter/extension-mail/mobile/mailboxes";
import { MailboxAvatar, mailPlaces, placeIcon } from "./mail-places.tsx";

export function MailButton({
  title,
  icon,
  onPress,
  selected,
  onLongPress,
  disabled,
  children,
}: {
  title: string;
  icon?: IconName;
  onPress: () => void;
  selected?: boolean;
  onLongPress?: () => void;
  disabled?: boolean;
  children?: ReactNode;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      onLongPress={onLongPress}
      style={({ pressed }) => [
        styles.button,
        selected && { backgroundColor: alpha(theme.colors.primary, 0.13) },
        { opacity: disabled ? 0.35 : pressed ? 0.6 : 1 },
      ]}
    >
      {children ??
        (icon && <Icon name={icon} size={21} color={selected ? "primary" : "foreground"} />)}
    </Pressable>
  );
}

/**
 * Otter Mail's bottom bar: split iOS 26/27 Liquid Glass bar over a smooth `EdgeFade` —
 * a detached circular Liquid Glass mailbox selector on the left, paired with a floating
 * Search + Compose glass pill on the right (Settings and Folder selection live at the top).
 */
export function MailBar({
  look,
  mailboxes,
  currentId,
  hidden = false,
  onPickMailbox,
  onManageMailboxes,
  onSearch,
  onCompose,
  onDrafts,
}: {
  /** The mailbox's picture and name. */
  look: MailAccount;
  mailboxes: (Mailbox | CustomBox)[];
  currentId: string;
  hidden?: boolean;
  onPickMailbox: (id: string) => void;
  onManageMailboxes: () => void;
  onSearch: () => void;
  onCompose: () => void;
  onDrafts: () => void;
}) {
  const theme = useTheme();
  const mailboxName = getAccountDisplayName(look);
  const mailboxActions: MenuAction[] = mailboxes.map((entry) => ({
    title: getAccountDisplayName(entry.look),
    icon: isCustomBox(entry) ? "tray.2" : "envelope",
    selected: entry.look.id === currentId,
    onPress: () => onPickMailbox(entry.look.id),
  }));

  return (
    <FloatingBar
      hidden={hidden}
      pill={
        <GlassGroup spacing={10} style={styles.splitRow}>
          <MenuButton
            accessibilityLabel={`Mailbox, ${mailboxName}`}
            sections={[
              mailboxActions,
              [{ title: "Manage mailboxes", icon: "gearshape", onPress: onManageMailboxes }],
            ]}
          >
            <Glass interactive style={styles.mailboxButton}>
              <MailboxAvatar mailbox={look} size={26} />
            </Glass>
          </MenuButton>
          <DockPill style={styles.searchPill}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Search"
              onPress={onSearch}
              style={styles.search}
            >
              <Icon name="magnifyingglass" size={15} color="mutedForeground" />
              <Text size="lg" color="mutedForeground" numberOfLines={1} style={{ flex: 1 }}>
                Search {mailboxName}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Compose"
              onPress={onCompose}
              accessibilityActions={[{ name: "drafts", label: "Recent drafts" }]}
              onAccessibilityAction={onDrafts}
              onLongPress={() => {
                haptics.impact();
                onDrafts();
              }}
              style={[styles.dockIcon, { backgroundColor: theme.colors.foreground }]}
            >
              <Icon name="square.and.pencil" size={16} tint={theme.colors.canvas} />
            </Pressable>
          </DockPill>
        </GlassGroup>
      }
    />
  );
}

export function MailSheet({
  title,
  visible,
  onClose,
  children,
}: {
  title: string;
  visible: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.scrim}>
        <Pressable style={StyleSheet.absoluteFill} accessible={false} onPress={onClose} />
        <View
          accessibilityViewIsModal
          style={[
            styles.sheet,
            {
              backgroundColor: theme.colors.canvas,
              borderColor: theme.colors.border,
              marginBottom: insets.bottom + 8,
              marginTop: insets.top + 12,
            },
          ]}
        >
          <View style={styles.sheetHeader}>
            <Text size="lg" weight="semibold" accessibilityRole="header">
              {title}
            </Text>
            <MailButton title="Close" icon="xmark" onPress={onClose} />
          </View>
          <ScrollView
            bounces={false}
            contentContainerStyle={styles.sheetRows}
            keyboardShouldPersistTaps="handled"
          >
            {children}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

export function SheetRow({
  title,
  icon,
  leading,
  detail,
  selected,
  onPress,
}: {
  title: string;
  icon?: IconName;
  leading?: ReactNode;
  detail?: string | number;
  selected?: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={({ pressed }) => [
        styles.sheetRow,
        { backgroundColor: pressed ? theme.colors.card : "transparent" },
      ]}
    >
      {leading ?? (icon && <Icon name={icon} />)}
      <View style={{ flex: 1 }}>
        <Text size="base" numberOfLines={1}>
          {title}
        </Text>
        {typeof detail === "string" && (
          <Text size="sm" color="mutedForeground" numberOfLines={1}>
            {detail}
          </Text>
        )}
      </View>
      {typeof detail === "number" && detail > 0 && (
        <Text size="sm" color="mutedForeground">
          {detail}
        </Text>
      )}
      {selected && <Icon name="checkmark" color="primary" size={15} />}
    </Pressable>
  );
}

export function MailboxPicker({
  mailboxes,
  current,
  visible,
  onClose,
  onPick,
}: {
  mailboxes: Mailbox[];
  current: string;
  visible: boolean;
  onClose: () => void;
  onPick: (id: string) => void;
}) {
  return (
    <MailSheet title="Mailboxes" visible={visible} onClose={onClose}>
      {mailboxes.map(({ look, account }) => (
        <SheetRow
          key={look.id}
          title={getAccountDisplayName(look)}
          detail={account.signedOut ? `${look.email} · Signed out` : look.email}
          leading={<MailboxAvatar mailbox={look} />}
          selected={look.id === current}
          onPress={() => onPick(look.id)}
        />
      ))}
    </MailSheet>
  );
}

/** Height of the floating mail pill over the safe area. */
export const MAIL_BAR_HEIGHT = FLOATING_BAR_TUCKED_HEIGHT;

/** A card over the list, above the bar, at one end of it; tapping elsewhere closes it. */
export function MailPopover({
  visible,
  align,
  onClose,
  children,
}: {
  visible: boolean;
  align: "left" | "right";
  onClose: () => void;
  children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  return (
    <GlassPopover
      visible={visible}
      bottom={insets.bottom + MAIL_BAR_HEIGHT + 12}
      align={align}
      onClose={onClose}
    >
      {children}
    </GlassPopover>
  );
}

/** Drafts count what's in them; All Mail nothing; the rest what's unread. */
function placeCount(id: string, label: MailLabel | undefined) {
  if (id === "DRAFT") return label?.total;
  if (id === ALL_MAIL_LABEL_ID) return undefined;
  return label?.unread;
}

/** Native SwiftUI menu sections for selecting any folder/label in a mailbox. */
export function useFolderMenuSections({
  mailbox,
  labels,
  selected,
  onPick,
  onSync,
}: {
  mailbox: Mailbox;
  labels: MailLabel[];
  selected: string;
  onPick: (id: string) => void;
  onSync: () => void;
}): MenuAction[][] {
  const status = useSyncStatus(mailbox.account.id);
  const places = mailPlaces(mailbox.account, labels);
  const toAction = (entry: (typeof places.system)[number]): MenuAction => {
    const count = placeCount(entry.id, entry.label);
    return {
      title: count ? `${entry.title} (${count})` : entry.title,
      icon: entry.icon,
      selected: entry.id === selected,
      onPress: () => onPick(entry.id),
    };
  };
  return [
    places.system.map(toAction),
    places.folders.map(toAction),
    places.categories.map(toAction),
    mailbox.account.signedOut
      ? []
      : [
          {
            title: status ? `Sync now · ${syncLabel(status)}` : "Sync now",
            icon: "arrow.clockwise",
            onPress: onSync,
          },
        ],
  ];
}

/** Native SwiftUI menu sections for selecting any folder in a custom mailbox. */
export function useCustomFolderMenuSections({
  box,
  selected,
  onPick,
}: {
  box: CustomBox;
  selected: string;
  onPick: (id: string) => void;
}): MenuAction[][] {
  const stars = customStars(box);
  const counts = useCombinedCounts(
    CUSTOM_MAILBOX_FOLDERS.map((id) => customFolderRules(box.members, id)),
  );
  return [
    CUSTOM_MAILBOX_FOLDERS.map((id, index) => {
      const count = id === "DRAFT" ? counts[index]?.total : counts[index]?.unread;
      const name = customFolderName(id, stars);
      return {
        title: count ? `${name} (${count})` : name,
        icon: placeIcon(id, stars),
        selected: id === selected,
        onPress: () => onPick(id),
      };
    }),
  ];
}

/** Starred where any of its mailboxes has stars, Flagged where they all have flags. */
export const customStars = (box: CustomBox) =>
  box.members.length === 0 ||
  box.members.some(({ account }) => Boolean(capabilitiesOf(account).stars));

export const customFolderName = (id: string, stars: boolean) =>
  folderName(id, { ...capabilitiesOf(undefined), stars }) ?? id;

/** What's newest in Drafts, plus New message (long-press Compose). */
export function RecentsCard({
  folder,
  messages,
  onOpen,
  onCompose,
}: {
  folder: string;
  messages: MessageSummary[];
  onOpen: (message: MessageSummary) => void;
  onCompose: () => void;
}) {
  return (
    <GlassCard radius={22} style={{ width: 250, padding: 6 }}>
      {messages.slice(0, 5).map((message) => (
        <GlassCardRow
          key={message.threadId}
          compact
          title={message.subject || "(No subject)"}
          leading={
            <Icon
              name={folder === "DRAFT" ? "doc" : "envelope"}
              size={13}
              style={styles.recentIcon}
            />
          }
          dot={message.threadUnread ?? message.unread}
          onPress={() => onOpen(message)}
        />
      ))}
      <GlassCardRow
        compact
        title="New message"
        leading={<Icon name="square.and.pencil" size={14} style={styles.recentIcon} />}
        onPress={onCompose}
      />
    </GlassCard>
  );
}

// Keep unused imports out of bundle — helper re-exported if needed elsewhere.
export { memberName, useLabels };

const styles = StyleSheet.create({
  splitRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  mailboxButton: {
    width: FLOATING_PILL_HEIGHT,
    height: FLOATING_PILL_HEIGHT,
    alignItems: "center",
    justifyContent: "center",
  },
  searchPill: {
    flex: 1,
  },
  dockIcon: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: "center",
    justifyContent: "center",
  },
  search: {
    flex: 1,
    minHeight: 38,
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 12,
    gap: 8,
  },
  button: {
    minWidth: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 22,
  },
  scrim: { flex: 1, justifyContent: "flex-end", backgroundColor: "#0006", paddingHorizontal: 10 },
  sheet: {
    maxHeight: "82%",
    borderRadius: 32,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  sheetHeader: {
    minHeight: 58,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingLeft: 18,
    paddingRight: 6,
  },
  sheetRows: { paddingHorizontal: 8, paddingBottom: 12 },
  recentIcon: { width: 18 },
  sheetRow: {
    minHeight: 46,
    flexDirection: "row",
    alignItems: "center",
    gap: 13,
    paddingHorizontal: 12,
    borderRadius: 18,
  },
});
