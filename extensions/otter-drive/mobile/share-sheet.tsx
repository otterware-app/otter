import { host } from "@otter/client/host";
import {
  driveApi,
  type AccessEntry,
  type DrivePerson,
  type ShareRole,
  type ShareTarget,
  type Sharing,
} from "@otter/extension-otter-drive/shared/api";
import { errorText, useRefresh } from "@otter/extension-otter-drive/shared/hooks";
import { Avatar } from "@otter/ui-native/components/avatar";
import { Button } from "@otter/ui-native/components/button";
import { Icon } from "@otter/ui-native/components/icon";
import {
  SettingsCell,
  SettingsFooterText,
  SettingsSection,
  SettingsSwitchRow,
} from "@otter/ui-native/components/settings";
import { SettingsField } from "@otter/ui-native/components/settings-field";
import { Sheet } from "@otter/ui-native/components/sheet";
import { Spinner } from "@otter/ui-native/components/spinner";
import { Text } from "@otter/ui-native/components/text";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import { router, useLocalSearchParams } from "expo-router";
import { useState, type ReactNode } from "react";
import { ActionSheetIOS, Pressable, View } from "react-native";

import { PickerRow } from "@otter/ui-native/components/picker-row";

const BASE = "https://drive.otterware.app";
const ROLE_LABEL: Record<ShareRole | "owner", string> = {
  viewer: "Viewer",
  editor: "Editor",
  owner: "Owner",
};
const ROLES = [
  { value: "viewer", label: "Viewer" },
  { value: "editor", label: "Editor" },
];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const names = (people: string[]) =>
  people.length <= 2
    ? people.join(" and ")
    : `${people.slice(0, 2).join(", ")} and ${people.length - 2} more`;

const notice = (tone: "success" | "error", title: string, body?: string) =>
  host().notice({ tone, title, body });

type ShareParams = {
  type: "artifact" | "folder";
  id: string;
  name: string;
  folder?: string;
  url?: string;
};
type Change = <T extends { data: Sharing } | null>(
  action: () => Promise<T>,
) => Promise<T | undefined>;

const holdsMembers = (sharing: Sharing | undefined) => sharing?.resource.folderKind === "shared";
const isMyDrive = (sharing: Sharing | undefined) => sharing?.resource.folderKind === "personal";

const emailsIn = (typed: string) => [
  ...new Set(
    typed
      .split(/[\s,;]+/)
      .map((e) => e.trim().toLowerCase())
      .filter((e) => EMAIL.test(e)),
  ),
];

function shareLink(params: ShareParams, sharing: Sharing | undefined) {
  const page =
    params.type === "folder" ? `${BASE}/home?folder=${encodeURIComponent(params.id)}` : BASE;
  return sharing?.link?.url ?? params.url ?? page;
}

const copyLink = (link: string) =>
  void Clipboard.setStringAsync(link).then(
    () => notice("success", "Link copied"),
    () => notice("error", "Couldn't copy it."),
  );

function whoGetsAccess(type: ShareParams["type"], sharing: Sharing | undefined) {
  if (holdsMembers(sharing))
    return "Members can open everything in this shared drive. Editors also add and change it.";
  if (isMyDrive(sharing))
    return "My Drive is yours alone. Share the folders and documents in it instead.";
  if (sharing && !sharing.canShare)
    return "You can see who has access. Ask an editor to share it with more people.";
  return type === "folder"
    ? "People get access to the folder and everything in it."
    : "People get access to this document.";
}

function useSharing(target: ShareTarget) {
  const qc = useQueryClient();
  const refresh = useRefresh();
  const queryKey = ["otter-drive", "sharing", target.type, target.id];
  const { data, error } = useQuery({
    queryKey,
    queryFn: () => driveApi.sharing(target),
    retry: false,
  });
  const [busy, setBusy] = useState(false);
  const change: Change = async (action) => {
    setBusy(true);
    try {
      const result = await action();
      if (result) qc.setQueryData(queryKey, result.data);
      void refresh();
      return result;
    } catch (error) {
      notice("error", errorText(error));
      return undefined;
    } finally {
      setBusy(false);
    }
  };
  return { data, error, busy, change };
}

function noticeSent(
  emails: string[],
  drive: string | null,
  notified: boolean | undefined,
  notify: boolean,
) {
  if (drive !== null) return notice("success", `Added ${names(emails)} to ${drive}`);
  const title = `Shared with ${names(emails)}`;
  if (notified) return notice("success", title);
  notice(
    "success",
    title,
    notify ? "They weren't emailed, so send them the link." : "Send them the link to open it.",
  );
}

function useInvitation(target: ShareTarget, sharing: Sharing | undefined, change: Change) {
  const [typed, setTyped] = useState("");
  const [role, setRole] = useState<ShareRole>("editor");
  const [notify, setNotify] = useState(true);
  const [message, setMessage] = useState("");
  const emails = emailsIn(typed);

  const send = async () => {
    if (!emails.length || !sharing) return;
    const note = message.trim();
    const result = await change(() =>
      driveApi.sharePeople(target, { emails, role, notify, ...(note ? { message: note } : {}) }),
    );
    if (!result) return;
    setTyped("");
    setMessage("");
    const drive = holdsMembers(sharing) ? sharing.resource.name : null;
    noticeSent(emails, drive, result.notified, notify);
  };
  return { typed, setTyped, role, setRole, notify, setNotify, message, setMessage, emails, send };
}

function sendLabel(busy: boolean, toDrive: boolean, notify: boolean) {
  if (busy) return "Sharing…";
  if (toDrive) return "Add";
  return notify ? "Send" : "Share";
}

function AddPeople({
  invitation,
  toDrive,
  busy,
}: {
  invitation: ReturnType<typeof useInvitation>;
  toDrive: boolean;
  busy: boolean;
}) {
  const { emails, notify } = invitation;
  const offersNotice = !toDrive && emails.length > 0;
  const send = () => void invitation.send();
  return (
    <>
      <SettingsSection title={toDrive ? "Add members" : "Add people"}>
        <SettingsField
          placeholder="Email addresses"
          value={invitation.typed}
          onChangeText={invitation.setTyped}
          onSubmit={send}
        />
        <PickerRow
          title="Role"
          value={invitation.role}
          options={ROLES}
          onChange={(next) => invitation.setRole(next as ShareRole)}
        />
        {offersNotice ? (
          <SettingsSwitchRow
            title="Notify people"
            value={notify}
            onValueChange={invitation.setNotify}
          />
        ) : null}
        {offersNotice && notify ? (
          <SettingsField
            placeholder="Message"
            value={invitation.message}
            onChangeText={invitation.setMessage}
          />
        ) : null}
      </SettingsSection>
      {emails.length ? (
        <Button
          title={sendLabel(busy, toDrive, notify)}
          icon={toDrive ? "person.badge.plus" : "paperplane"}
          variant="primary"
          size="lg"
          disabled={busy}
          style={{ alignSelf: "stretch" }}
          onPress={send}
        />
      ) : null}
    </>
  );
}

function accessNote(entry: AccessEntry) {
  if (entry.inheritedFrom) return `Access from “${entry.inheritedFrom.name}”`;
  if (entry.viaLink) return "Opened the link";
  return entry.userId ? null : "Hasn't signed in yet";
}

function PeopleWithAccess({
  sharing,
  isYou,
  onEdit,
}: {
  sharing: Sharing;
  isYou: (person: DrivePerson) => boolean;
  onEdit: ((entry: AccessEntry) => void) | undefined;
}) {
  const { owner, drive, people, canShare } = sharing;
  const toDrive = holdsMembers(sharing);
  const editable = (entry: AccessEntry) =>
    !entry.inheritedFrom && (canShare || (isYou(entry) && !toDrive));
  return (
    <SettingsSection title={toDrive ? "Members" : "People with access"}>
      <PersonRow person={owner} you={isYou(owner)} trailing="Owner" />
      {!toDrive && drive.kind === "shared" ? (
        <SettingsCell>
          <View style={{ width: 32, alignItems: "center" }}>
            <Icon name="person.2.fill" size={16} color="mutedForeground" />
          </View>
          <View style={{ flex: 1, paddingVertical: 8 }}>
            <Text size="base" numberOfLines={1}>
              Members of {drive.name}
            </Text>
            <Text size="body" color="mutedForeground">
              {drive.memberCount} {drive.memberCount === 1 ? "person" : "people"}
            </Text>
          </View>
          <Text size="sm" color="mutedForeground">
            Shared drive
          </Text>
        </SettingsCell>
      ) : null}
      {people.map((entry) => (
        <PersonRow
          key={entry.id}
          person={entry}
          you={isYou(entry)}
          note={accessNote(entry)}
          trailing={ROLE_LABEL[entry.role]}
          onPress={onEdit && editable(entry) ? () => onEdit(entry) : undefined}
        />
      ))}
    </SettingsSection>
  );
}

/** A document's or folder's sharing (the web's Share dialog); a shared drive's, its members. */
export function ShareSheet() {
  const params = useLocalSearchParams<ShareParams>();
  const target: ShareTarget = {
    type: params.type,
    id: params.id,
    ...(params.folder ? { folderId: params.folder } : {}),
  };
  const { data, error, busy, change } = useSharing(target);
  const me = useQuery({
    queryKey: ["otter-drive", "me"],
    queryFn: driveApi.me,
    staleTime: Infinity,
  });
  const invitation = useInvitation(target, data, change);
  const isYou = (person: DrivePerson) => Boolean(me.data && person.userId === me.data.userId);

  const removeAccess = async (entry: AccessEntry) => {
    const you = isYou(entry);
    const left = await change(() => driveApi.setShareRole(target, entry.id, null));
    if (left === undefined || !you) return;
    notice("success", `Removed “${params.name}” from Shared with me`);
    router.back();
  };
  const editEntry = (entry: AccessEntry) => {
    const roles: ShareRole[] = data?.canShare ? ["viewer", "editor"] : [];
    ActionSheetIOS.showActionSheetWithOptions(
      {
        title: entry.name || entry.email,
        options: [
          ...roles.map((role) => `${ROLE_LABEL[role]}${role === entry.role ? " ✓" : ""}`),
          isYou(entry) ? "Remove my access" : "Remove access",
          "Cancel",
        ],
        destructiveButtonIndex: roles.length,
        cancelButtonIndex: roles.length + 1,
      },
      (index) => {
        const role = roles[index];
        if (index === roles.length) void removeAccess(entry);
        else if (role && role !== entry.role)
          void change(() => driveApi.setShareRole(target, entry.id, role));
      },
    );
  };
  const editGeneralAccess = (sharing: Sharing) => {
    const choices: (ShareRole | null)[] = [null, "viewer", "editor"];
    ActionSheetIOS.showActionSheetWithOptions(
      {
        title: "General access",
        options: [
          "Restricted: only people added",
          "Anyone with the link can view",
          "Anyone with the link can edit",
          "Cancel",
        ],
        cancelButtonIndex: choices.length,
      },
      (index) => {
        const next = choices[index];
        if (next !== undefined && next !== (sharing.link?.role ?? null))
          void change(() => driveApi.setShareLink(target, next));
      },
    );
  };

  const content = (sharing: Sharing) => (
    <>
      {sharing.canShare ? (
        <AddPeople invitation={invitation} toDrive={holdsMembers(sharing)} busy={busy} />
      ) : null}
      <PeopleWithAccess sharing={sharing} isYou={isYou} onEdit={busy ? undefined : editEntry} />
      {!holdsMembers(sharing) && !isMyDrive(sharing) ? (
        <SettingsSection title="General access">
          <GeneralAccess
            sharing={sharing}
            onPress={sharing.canShare && !busy ? () => editGeneralAccess(sharing) : undefined}
          />
        </SettingsSection>
      ) : null}
    </>
  );

  return (
    <Sheet
      title={holdsMembers(data) ? "Members" : "Share"}
      onCancel={() => router.back()}
      cancelLabel="Close"
      trailing={
        data && !isMyDrive(data) ? (
          <Button
            title="Copy link"
            icon="link"
            variant="glass"
            size="sm"
            onPress={() => copyLink(shareLink(params, data))}
          />
        ) : undefined
      }
    >
      <View style={{ paddingHorizontal: 8, gap: 2 }}>
        <Text size="base" weight="semibold" numberOfLines={2}>
          {params.name}
        </Text>
        <SettingsFooterText>{whoGetsAccess(params.type, data)}</SettingsFooterText>
      </View>
      {error ? (
        <Text size="base" color="errorForeground" style={{ paddingHorizontal: 8 }}>
          {errorText(error)}
        </Text>
      ) : data ? (
        content(data)
      ) : (
        <View style={{ paddingVertical: 40, alignItems: "center" }}>
          <Spinner />
        </View>
      )}
    </Sheet>
  );
}

function PersonRow({
  person,
  you,
  note,
  trailing,
  onPress,
}: {
  person: DrivePerson;
  you: boolean;
  note?: string | null;
  trailing: string;
  onPress?: () => void;
}) {
  const detail = [person.name ? person.email : null, note].filter(Boolean).join(" · ");
  const cell = (
    <SettingsCell>
      <Avatar
        size={32}
        source={person.image}
        initials={(person.name || person.email).trim().charAt(0).toUpperCase()}
      />
      <View style={{ flex: 1, paddingVertical: 8 }}>
        <Text size="base" numberOfLines={1}>
          {person.name || person.email}
          {you ? (
            <Text size="base" color="mutedForeground">
              {" "}
              (you)
            </Text>
          ) : null}
        </Text>
        {detail ? (
          <Text size="body" color="mutedForeground" numberOfLines={1}>
            {detail}
          </Text>
        ) : null}
      </View>
      <Text size="sm" color="mutedForeground">
        {trailing}
      </Text>
      {onPress ? <Icon name="chevron.up.chevron.down" size={11} color="faintForeground" /> : null}
    </SettingsCell>
  );
  return onPress ? (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityHint="Changes their access"
      style={({ pressed }) => ({ opacity: pressed ? 0.5 : 1 })}
    >
      {cell}
    </Pressable>
  ) : (
    cell
  );
}

function GeneralAccess({ sharing, onPress }: { sharing: Sharing; onPress?: () => void }) {
  const open =
    sharing.link ?? (sharing.inheritedLink ? { role: sharing.inheritedLink.role } : null);
  const body: ReactNode = (
    <SettingsCell>
      <View style={{ width: 32, alignItems: "center" }}>
        <Icon name={open ? "globe" : "lock"} size={17} color="mutedForeground" />
      </View>
      <View style={{ flex: 1, paddingVertical: 8 }}>
        <Text size="base">{open ? "Anyone with the link" : "Restricted"}</Text>
        <Text size="body" color="mutedForeground">
          {sharing.inheritedLink && !sharing.link
            ? `From “${sharing.inheritedLink.folderName}”: anyone with its link can ${sharing.inheritedLink.role === "editor" ? "edit" : "view"}`
            : open
              ? `Can ${open.role === "editor" ? "edit" : "view"}`
              : "Only people added can open it"}
        </Text>
      </View>
      {onPress ? <Icon name="chevron.up.chevron.down" size={11} color="faintForeground" /> : null}
    </SettingsCell>
  );
  return onPress ? (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      style={({ pressed }) => ({ opacity: pressed ? 0.5 : 1 })}
    >
      {body}
    </Pressable>
  ) : (
    body
  );
}
