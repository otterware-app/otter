import { customFolderRules, type CustomMember } from "../client/custom-mailboxes.ts";
import {
  useAccountSync,
  useCombinedMessages,
  useMessages,
  useSyncAccountLabels,
} from "../client/hooks.ts";
import type { MessageSummary } from "../client/types.ts";
import { mailboxPrincipal } from "@otter/contracts/mail";
import { Button } from "@otter/ui-native/components/button";
import { EmptyState } from "@otter/ui-native/components/empty-state";
import { TopHeaderFade } from "@otter/ui-native/components/glass";
import { Stack, useRouter } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import {
  MailBar,
  MailPopover,
  RecentsCard,
} from "@otter/otter-mail-mobile/extension-kit/frame/mail-bar";
import {
  mailHref,
  setPlace,
  usePlace,
} from "@otter/otter-mail-mobile/extension-kit/frame/navigation";
import { customFolder, lookId, memberOf, ownFolder } from "./mailbox/custom-folders.ts";
import { CustomMailboxList } from "./mailbox/custom-mailbox-list.tsx";
import { MailboxList } from "./mailbox/mailbox-list.tsx";
import { isCustomBox, useMailboxes, type CustomBox, type Mailbox } from "./mailboxes.ts";

const empty: MessageSummary[] = [];

/** Syncs the mailbox and refreshes its lists, apart from the home: its status moves at every poll. */
function AccountSync({ accountId }: { accountId: string }) {
  useAccountSync(accountId);
  return null;
}

function MembersSync({ members }: { members: CustomMember[] }) {
  useSyncAccountLabels([...new Set(members.map(({ account }) => account.id))], true);
  return null;
}

/**
 * The mail: the place chosen, or the first mailbox on when it's gone or turned off (in Settings,
 * over it), so nothing over it is taken away.
 */
export function HomeScreen() {
  const router = useRouter();
  const place = usePlace();
  const { mailboxes, ordered } = useMailboxes();
  const enabled = mailboxes.filter((mailbox) => mailbox.enabled);
  const switcher = ordered(enabled);
  const chosen = switcher.find(({ look }) => look.id === place.account);
  const current = chosen ?? switcher[0];
  if (!current) {
    return (
      <>
        <Stack.Screen options={{ title: "Mail" }} />
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button
            icon="gearshape"
            accessibilityLabel="Settings"
            onPress={() => router.push("/settings")}
          />
        </Stack.Toolbar>
        <View style={styles.off}>
          <EmptyState
            icon="tray"
            title="Every mailbox is off"
            description="Turn one on to read its mail here."
            actions={
              <Button
                title="Mailboxes"
                onPress={() => router.push("/settings/mailboxes", { withAnchor: true })}
              />
            }
          />
        </View>
      </>
    );
  }
  const label = chosen ? place.label : "INBOX";
  return (
    <Home
      current={current}
      label={isCustomBox(current) ? customFolder(label) : label}
      mailboxes={enabled}
      switcher={switcher}
    />
  );
}

/** A place's list under the native header & floating glass pill, which stay as the place changes. */
function Home({
  current,
  label,
  mailboxes,
  switcher,
}: {
  current: Mailbox | CustomBox;
  label: string;
  mailboxes: Mailbox[];
  /** What the mailbox picker offers: the mailboxes and the custom mailboxes, in order. */
  switcher: (Mailbox | CustomBox)[];
}) {
  const router = useRouter();
  const box = isCustomBox(current) ? current : null;
  const mailbox = isCustomBox(current) ? null : current;
  const { look } = current;
  const [draftsOpen, setDraftsOpen] = useState(false);
  const [selected, setSelected] = useState<Set<string> | null>(null);
  const place = JSON.stringify([
    look.id,
    label,
    mailbox
      ? mailboxPrincipal(mailbox.account)
      : box?.members.map(({ account }) => mailboxPrincipal(account)),
  ]);
  const [shownPlace, setShownPlace] = useState(place);
  if (shownPlace !== place) {
    setShownPlace(place);
    setDraftsOpen(false);
    setSelected(null);
  }
  const accountId = mailbox?.account.id ?? null;
  const alias = mailbox?.alias;
  const recentDrafts = useMessages(draftsOpen ? accountId : null, "DRAFT", alias);
  const recentCustomDrafts = useCombinedMessages(
    customFolderRules(box?.members ?? [], "DRAFT"),
    draftsOpen,
  );
  const writer = box ? box.members[0] && lookId(box.members[0]) : look.id;

  function compose() {
    if (writer) router.push({ pathname: "/compose", params: { account: writer } });
  }

  function openRecent(message: MessageSummary) {
    setDraftsOpen(false);
    setPlace(look.id, "DRAFT");
    if (!box) return router.push(mailHref(look.id, "DRAFT", message));
    const member = memberOf(box.members, message);
    if (member) router.push(mailHref(lookId(member), ownFolder(member, "DRAFT"), message));
  }

  return (
    <View style={{ flex: 1 }}>
      {isCustomBox(current) ? (
        <MembersSync members={current.members} />
      ) : (
        <AccountSync accountId={current.account.id} />
      )}
      {isCustomBox(current) ? (
        <CustomMailboxList key={place} box={current} folder={label} />
      ) : (
        <MailboxList
          key={place}
          mailbox={current}
          label={label}
          mailboxes={mailboxes}
          selected={selected}
          setSelected={setSelected}
        />
      )}
      <TopHeaderFade />
      <MailPopover visible={draftsOpen} align="right" onClose={() => setDraftsOpen(false)}>
        <RecentsCard
          folder="DRAFT"
          messages={(box ? recentCustomDrafts : recentDrafts).data?.pages[0]?.messages ?? empty}
          onOpen={openRecent}
          onCompose={() => {
            setDraftsOpen(false);
            compose();
          }}
        />
      </MailPopover>
      <MailBar
        look={look}
        mailboxes={switcher}
        currentId={look.id}
        hidden={Boolean(selected)}
        onPickMailbox={(id) => {
          setDraftsOpen(false);
          setPlace(id);
        }}
        onManageMailboxes={() => {
          setDraftsOpen(false);
          router.push("/settings/mailboxes", { withAnchor: true });
        }}
        onSearch={() => {
          if (writer) router.push({ pathname: "/search", params: { account: writer } });
        }}
        onCompose={compose}
        onDrafts={() => setDraftsOpen(true)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  off: { flex: 1, justifyContent: "center", paddingHorizontal: 24 },
});
