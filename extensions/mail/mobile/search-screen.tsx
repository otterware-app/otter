import { getAccountDisplayName } from "@otter/client/account-style";
import { capabilitiesOf } from "../client/capabilities.ts";
import { hasToken, setOperator, toggleToken } from "../client/gmail-query.ts";
import { useDebouncedValue, useMailSearch, useMessages } from "../client/hooks.ts";
import { ALL_MAIL_LABEL_ID } from "../client/label-names.ts";
import type { MailAccount, MessageSummary } from "../client/types.ts";
import { Button } from "@otter/ui-native/components/button";
import { Chip } from "@otter/ui-native/components/chip";
import { EmptyState } from "@otter/ui-native/components/empty-state";
import { Glass, GlassGroup } from "@otter/ui-native/components/glass";
import { Icon, type IconName } from "@otter/ui-native/components/icon";
import { Spinner } from "@otter/ui-native/components/spinner";
import { Text } from "@otter/ui-native/components/text";
import { alpha, typeStyle, useTheme } from "@otter/ui-native/theme";
import { FlashList } from "@shopify/flash-list";
import { useLocalSearchParams, useRouter } from "expo-router";
import { track } from "@otter/client/usage";
import { useEffect, useMemo, useState } from "react";
import { Keyboard, Pressable, ScrollView, StyleSheet, TextInput, View } from "react-native";

import { MailboxPicker, MailButton } from "@otter/otter-mail-mobile/extension-kit/frame/mail-bar";
import { MailRow } from "./mail-row.tsx";
import { useMailboxes, type Mailbox } from "./mailboxes.ts";
import { frequentSenders, type Person } from "./search/frequent-senders.ts";
import { SenderAvatar } from "./sender-avatar.tsx";

const threadKey = (message: MessageSummary) => `${message.accountId}:${message.threadId}`;

function useSearchResults(query: string, mailbox: Mailbox | undefined) {
  const wanted = query.trim();
  const search = useDebouncedValue(wanted, 280);
  const searched = Boolean(search);
  useEffect(() => {
    if (searched) track("search");
  }, [searched]);
  const results = useMailSearch(search, mailbox ? [mailbox.look.id] : []);
  const messages = useMemo(() => {
    const byThread = new Map<string, MessageSummary>();
    for (const message of (results.data?.pages ?? []).flatMap((page) => page.messages)) {
      const key = threadKey(message);
      if (!byThread.has(key)) byThread.set(key, message);
    }
    return [...byThread.values()];
  }, [results.data]);
  const active = wanted !== "";
  const searching = active && (search !== wanted || results.isPending);
  return { results, active, searching, messages: active && !searching ? messages : [] };
}

export function SearchScreen() {
  const { account } = useLocalSearchParams<{ account: string }>();
  const { mailboxes } = useMailboxes();
  const enabled = mailboxes.filter((mailbox) => mailbox.enabled);
  const [selected, setSelected] = useState(account);
  const [choosing, setChoosing] = useState(false);
  const mailbox = enabled.find(({ look }) => look.id === selected);
  const [query, setQuery] = useState("");
  const { results, active, searching, messages } = useSearchResults(query, mailbox);
  const inbox = useMessages(mailbox?.account.id ?? null, "INBOX", mailbox?.alias);
  const { email, sendAs } = mailbox?.account ?? {};
  const people = useMemo(
    () =>
      frequentSenders(
        (inbox.data?.pages ?? []).flatMap((page) => page.messages),
        { email, sendAs },
      ),
    [inbox.data, email, sendAs],
  );

  const notice = active ? incompleteNotice(results.data?.pages) : null;

  function refetchMore() {
    if (results.hasNextPage && !results.isFetchingNextPage) void results.fetchNextPage();
  }

  return (
    <View style={{ flex: 1 }}>
      <SearchBar query={query} onChange={setQuery} />
      {mailbox && enabled.length > 1 && (
        <View style={styles.mailbox}>
          <Chip
            text={getAccountDisplayName(mailbox.look)}
            variant="glass"
            onPress={() => {
              Keyboard.dismiss();
              setChoosing(true);
            }}
          />
        </View>
      )}
      <Filters account={mailbox?.account} query={query} titled={!active} onChange={setQuery} />
      <FlashList
        data={messages}
        keyExtractor={threadKey}
        renderItem={({ item }) => (
          <MailRow
            message={item}
            account={mailbox?.look.id ?? item.accountId ?? account}
            label={ALL_MAIL_LABEL_ID}
            route="/search/thread"
          />
        )}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{ paddingBottom: 22 }}
        onEndReached={refetchMore}
        ListHeaderComponent={
          notice ? (
            <Text size="sm" color="mutedForeground" style={styles.hint}>
              {notice}
            </Text>
          ) : null
        }
        ListEmptyComponent={
          active ? (
            <NoResults searching={searching} results={results} />
          ) : (
            <People
              people={people}
              account={mailbox?.account.id ?? account}
              onPick={(address) => setQuery((current) => setOperator(current, "from", address))}
            />
          )
        }
        ListFooterComponent={results.isFetchingNextPage ? <Spinner /> : null}
      />
      <MailboxPicker
        current={selected}
        mailboxes={enabled}
        visible={choosing}
        onClose={() => setChoosing(false)}
        onPick={(id) => {
          setSelected(id);
          setChoosing(false);
        }}
      />
    </View>
  );
}

function SearchBar({ query, onChange }: { query: string; onChange: (query: string) => void }) {
  const theme = useTheme();
  const router = useRouter();
  return (
    <GlassGroup spacing={10} style={styles.header}>
      <Glass interactive style={styles.search}>
        <Icon size={17} name="magnifyingglass" color="mutedForeground" />
        <TextInput
          autoFocus
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="search"
          accessibilityLabel="Search messages"
          placeholder="Search"
          placeholderTextColor={theme.colors.mutedForeground}
          selectionColor={theme.colors.primary}
          value={query}
          onChangeText={onChange}
          style={[
            typeStyle(theme, "lg", "regular"),
            { flex: 1, color: theme.colors.foreground, paddingVertical: 0 },
          ]}
        />
        {query && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Clear search"
            hitSlop={8}
            onPress={() => onChange("")}
          >
            <Icon name="xmark.circle.fill" size={17} color="mutedForeground" />
          </Pressable>
        )}
      </Glass>
      <Glass shape="circle" interactive>
        <MailButton title="Close search" icon="xmark" onPress={() => router.back()} />
      </Glass>
    </GlassGroup>
  );
}

function Filters({
  account,
  query,
  titled,
  onChange,
}: {
  account: MailAccount | undefined;
  query: string;
  titled: boolean;
  onChange: (update: (current: string) => string) => void;
}) {
  const { colors } = useTheme();
  const starred = capabilitiesOf(account).stars
    ? ({ title: "Starred", icon: "star" } as const)
    : ({ title: "Flagged", icon: "flag" } as const);
  const filters: { title: string; token: string; icon: IconName }[] = [
    { title: "Unread", token: "is:unread", icon: "envelope.badge" },
    { ...starred, token: "is:starred" },
    { title: "Attachments", token: "has:attachment", icon: "paperclip" },
  ];
  return (
    <View style={styles.filters}>
      {titled && <Heading>Filters</Heading>}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.chips}
      >
        {filters.map(({ title, token, icon }) => {
          const selected = hasToken(query, token);
          return (
            <Pressable
              key={token}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              onPress={() => onChange((current) => toggleToken(current, token))}
              style={({ pressed }) => [
                styles.chip,
                {
                  backgroundColor: selected
                    ? alpha(colors.primary, 0.16)
                    : alpha(colors.foreground, 0.06),
                  opacity: pressed ? 0.6 : 1,
                },
              ]}
            >
              <Icon name={icon} size={15} />
              <Text size="md">{title}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

function Heading({ children }: { children: string }) {
  return (
    <Text size="body" weight="medium" color="mutedForeground" style={styles.heading}>
      {children}
    </Text>
  );
}

type Results = ReturnType<typeof useMailSearch>;

function incompleteNotice(pages: NonNullable<Results["data"]>["pages"] | undefined) {
  if (pages?.some((page) => page.offline)) return "Searching mail on this iPhone while offline";
  if (pages?.some((page) => page.failed?.length)) return "Some results may be missing";
  return null;
}

function NoResults({ searching, results }: { searching: boolean; results: Results }) {
  if (searching) return <Spinner />;
  return (
    <EmptyState
      icon="magnifyingglass"
      title={results.isError ? "Couldn't search" : "No matching messages"}
      description={results.error?.message ?? "Try other words or filters."}
      actions={
        results.isError && <Button title="Try again" onPress={() => void results.refetch()} />
      }
    />
  );
}

function People({
  people,
  account,
  onPick,
}: {
  people: Person[];
  account: string;
  onPick: (email: string) => void;
}) {
  if (people.length === 0) return null;
  return (
    <View style={styles.people}>
      <Heading>People</Heading>
      {people.map((person) => (
        <Pressable
          key={person.email}
          accessibilityRole="button"
          accessibilityLabel={`Mail from ${person.name}`}
          onPress={() => onPick(person.email)}
          style={({ pressed }) => [styles.person, pressed && { opacity: 0.6 }]}
        >
          <SenderAvatar account={account} email={person.email} name={person.name} size={32} />
          <View style={styles.personText}>
            <Text size="md" numberOfLines={1}>
              {person.name}
            </Text>
            <Text size="xs" color="mutedForeground" numberOfLines={1}>
              {person.email}
            </Text>
          </View>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 16,
    paddingTop: 16,
  },
  search: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    height: 44,
    paddingHorizontal: 14,
  },
  mailbox: { alignSelf: "flex-start", paddingHorizontal: 16, paddingTop: 8 },
  filters: { paddingTop: 20, paddingBottom: 12, gap: 10 },
  heading: { paddingHorizontal: 20 },
  chips: { paddingHorizontal: 20, gap: 8 },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    height: 36,
    paddingHorizontal: 14,
    borderRadius: 18,
  },
  hint: { paddingHorizontal: 16, paddingBottom: 12 },
  people: { paddingTop: 12, gap: 4 },
  person: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    height: 50,
    paddingHorizontal: 20,
  },
  personText: { flex: 1, gap: 1 },
});
