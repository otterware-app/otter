import { getAccountDisplayName } from "@otter/client/account-style";
import { capabilitiesOf } from "../../client/capabilities.ts";
import type { MailAccount, MailLabel } from "../../client/types.ts";
import { Chip } from "@otter/ui-native/components/chip";
import { GlassGroup } from "@otter/ui-native/components/glass";
import { Icon, type IconName } from "@otter/ui-native/components/icon";
import { MenuButton, type MenuAction } from "@otter/ui-native/components/menu-button";
import { Text } from "@otter/ui-native/components/text";
import { useTheme } from "@otter/ui-native/theme";
import { Stack, useRouter } from "expo-router";
import type { ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";

import { useFolderMenuSections } from "@otter/otter-mail-mobile/extension-kit/frame/mail-bar";
import { placeIcon } from "@otter/otter-mail-mobile/extension-kit/frame/mail-places";
import { setPlace } from "@otter/otter-mail-mobile/extension-kit/frame/navigation";
import { UsageCard } from "@otter/otter-mail-mobile/extension-kit/frame/usage-card";
import type { RecoveryDraft } from "../draft-recovery.ts";
import type { Mailbox } from "../mailboxes.ts";
import type { MailboxListState } from "./use-mailbox-list.ts";

export function MailboxToolbar({
  title,
  look,
  children,
}: {
  title: string;
  look: MailAccount;
  children?: ReactNode;
}) {
  const router = useRouter();
  return (
    <>
      <Stack.Screen options={{ title: "" }} />
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.View hidesSharedBackground>
          <View
            style={{ flexDirection: "row", gap: 5 }}
            accessible
            accessibilityRole="header"
            accessibilityLabel={`${title}, ${getAccountDisplayName(look)}`}
          >
            <Text size="xl" weight="semibold" style={{ letterSpacing: -0.4 }}>
              {title}
            </Text>
            <Text size="xl" weight="medium" color="mutedForeground" style={{ letterSpacing: -0.4 }}>
              {getAccountDisplayName(look)}
            </Text>
          </View>
        </Stack.Toolbar.View>
      </Stack.Toolbar>
      <Stack.Toolbar placement="right">
        {children}
        <Stack.Toolbar.Button
          icon="gearshape"
          accessibilityLabel="Settings"
          onPress={() => router.push("/settings")}
        />
      </Stack.Toolbar>
    </>
  );
}

export function FolderHeader({
  mailbox,
  label,
  title,
  labels,
  drafts,
  signInNeeded,
  state,
}: {
  mailbox: Mailbox;
  label: string;
  title: string;
  labels: MailLabel[];
  drafts?: RecoveryDraft[];
  signInNeeded: boolean;
  state: MailboxListState;
}) {
  const { account, look } = mailbox;
  const theme = useTheme();
  const router = useRouter();
  const sections = useFolderMenuSections({
    mailbox,
    labels,
    selected: label,
    onPick: (id) => setPlace(look.id, id),
    onSync: state.syncNow,
  });
  return (
    <MailboxFilters
      title={title}
      icon={placeIcon(label, Boolean(capabilitiesOf(account).stars))}
      sections={sections}
      state={state}
    >
      {drafts?.map((draft) => (
        <Pressable
          key={draft.id}
          accessibilityRole="button"
          onPress={() =>
            router.push({
              pathname: "/compose",
              params: { account: look.id, recovery: draft.id },
            })
          }
          style={[styles.banner, { backgroundColor: theme.colors.card }]}
        >
          <Icon name="square.and.pencil" color="mutedForeground" />
          <View style={{ flex: 1 }}>
            <Text size="md" weight="medium" numberOfLines={1}>
              {draft.fields.subject || "(No subject)"}
            </Text>
            <Text size="body" color="mutedForeground">
              Saved on this iPhone
            </Text>
          </View>
          <Icon name="chevron.right" size={12} color="mutedForeground" />
        </Pressable>
      ))}
      {signInNeeded && (
        <Pressable
          onPress={() =>
            router.push(
              {
                pathname: "/settings/mailbox",
                params: { account: account.sharedVia ?? account.id },
              },
              { withAnchor: true },
            )
          }
          style={[styles.banner, { backgroundColor: theme.colors.card }]}
          accessibilityRole="button"
        >
          <Icon name="exclamationmark.triangle" color="warning" />
          <Text size="body" style={{ flex: 1 }}>
            Sign in again to sync this mailbox
          </Text>
          <Icon name="chevron.right" size={12} color="mutedForeground" />
        </Pressable>
      )}
    </MailboxFilters>
  );
}

export function MailboxFilters({
  title,
  icon,
  sections,
  state,
  children,
}: {
  title: string;
  icon: IconName;
  sections: MenuAction[][];
  state: Pick<MailboxListState, "unreadOnly" | "filter">;
  children?: ReactNode;
}) {
  return (
    <View style={styles.listTop}>
      <UsageCard />
      {children}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={{ marginHorizontal: -16 }}
        contentContainerStyle={styles.filters}
      >
        <GlassGroup spacing={8} style={styles.filterGroup}>
          <MenuButton accessibilityLabel={`Folder, ${title}`} sections={sections}>
            <Chip
              variant="glass"
              selected
              text={title}
              leading={<Icon name={icon} size={13} color="foreground" />}
            />
          </MenuButton>
          <Chip text="All" selected={!state.unreadOnly} onPress={() => state.filter(false)} />
          <Chip text="Unread" selected={state.unreadOnly} onPress={() => state.filter(true)} />
        </GlassGroup>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  listTop: { gap: 7, paddingHorizontal: 16 },
  filters: { paddingHorizontal: 16 },
  filterGroup: { flexDirection: "row", alignItems: "center", gap: 6 },
  banner: { flexDirection: "row", alignItems: "center", gap: 10, borderRadius: 16, padding: 12 },
});
