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

/** A document's or folder's sharing (the web's Share dialog); a shared drive's, its members. */
export function ShareSheet() {
  const params = useLocalSearchParams<{
    type: "artifact" | "folder";
    id: string;
    name: string;
    folder?: string;
    url?: string;
  }>();
  const qc = useQueryClient();
  const refresh = useRefresh();
  const target: ShareTarget = {
    type: params.type,
    id: params.id,
    ...(params.folder ? { folderId: params.folder } : {}),
  };
  const queryKey = ["otter-drive", "sharing", params.type, params.id];
  const sharing = useQuery({ queryKey, queryFn: () => driveApi.sharing(target), retry: false });
  const me = useQuery({
    queryKey: ["otter-drive", "me"],
    queryFn: driveApi.me,
    staleTime: Infinity,
  });
  const [typed, setTyped] = useState("");
  const [role, setRole] = useState<ShareRole>("editor");
  const [notify, setNotify] = useState(true);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const data = sharing.data;
  const isDrive = data?.resource.folderKind === "shared";
  const isMyDrive = data?.resource.folderKind === "personal";
  const emails = [
    ...new Set(
      typed
        .split(/[\s,;]+/)
        .map((e) => e.trim().toLowerCase())
        .filter((e) => EMAIL.test(e)),
    ),
  ];
  const you = (person: DrivePerson) => Boolean(me.data && person.userId === me.data.userId);
  const link = () =>
    data?.link?.url ??
    params.url ??
    (params.type === "folder" ? `${BASE}/home?folder=${encodeURIComponent(params.id)}` : BASE);
  const copyLink = () =>
    void Clipboard.setStringAsync(link()).then(
      () => notice("success", "Link copied"),
      () => notice("error", "Couldn't copy it."),
    );

  const change = async <T extends { data: Sharing } | null>(
    action: () => Promise<T>,
  ): Promise<T | undefined> => {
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

  const send = async () => {
    if (!emails.length || !data) return;
    const result = await change(() =>
      driveApi.sharePeople(target, {
        emails,
        role,
        notify,
        ...(message.trim() ? { message: message.trim() } : {}),
      }),
    );
    if (!result) return;
    setTyped("");
    setMessage("");
    if (isDrive) notice("success", `Added ${names(emails)} to ${data.resource.name}`);
    else if (result.notified) notice("success", `Shared with ${names(emails)}`);
    else
      notice(
        "success",
        `Shared with ${names(emails)}`,
        notify ? "They weren't emailed, so send them the link." : "Send them the link to open it.",
      );
  };

  const editEntry = (entry: AccessEntry) => {
    const self = you(entry);
    const roles = data?.canShare ? (["viewer", "editor"] as const) : [];
    const options = [
      ...roles.map((r) => `${ROLE_LABEL[r]}${r === entry.role ? " ✓" : ""}`),
      self ? "Remove my access" : "Remove access",
      "Cancel",
    ];
    ActionSheetIOS.showActionSheetWithOptions(
      {
        title: entry.name || entry.email,
        options,
        destructiveButtonIndex: roles.length,
        cancelButtonIndex: roles.length + 1,
      },
      (index) => {
        if (index < roles.length) {
          const next = roles[index]!;
          if (next !== entry.role) void change(() => driveApi.setShareRole(target, entry.id, next));
        } else if (index === roles.length) {
          void change(() => driveApi.setShareRole(target, entry.id, null)).then((left) => {
            if (left === undefined || !self) return;
            notice("success", `Removed “${params.name}” from Shared with me`);
            router.back();
          });
        }
      },
    );
  };

  const editLink = () => {
    if (!data) return;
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
        cancelButtonIndex: 3,
      },
      (index) => {
        if (index > 2) return;
        const next = choices[index]!;
        if (next !== (data.link?.role ?? null))
          void change(() => driveApi.setShareLink(target, next));
      },
    );
  };

  const description = isDrive
    ? "Members can open everything in this shared drive. Editors also add and change it."
    : isMyDrive
      ? "My Drive is yours alone. Share the folders and documents in it instead."
      : data && !data.canShare
        ? "You can see who has access. Ask an editor to share it with more people."
        : params.type === "folder"
          ? "People get access to the folder and everything in it."
          : "People get access to this document.";

  return (
    <Sheet
      title={isDrive ? "Members" : "Share"}
      onCancel={() => router.back()}
      cancelLabel="Close"
      trailing={
        data && !isMyDrive ? (
          <Button title="Copy link" icon="link" variant="glass" size="sm" onPress={copyLink} />
        ) : undefined
      }
    >
      <View style={{ paddingHorizontal: 8, gap: 2 }}>
        <Text size="base" weight="semibold" numberOfLines={2}>
          {params.name}
        </Text>
        <SettingsFooterText>{description}</SettingsFooterText>
      </View>
      {sharing.error ? (
        <Text size="base" color="errorForeground" style={{ paddingHorizontal: 8 }}>
          {errorText(sharing.error)}
        </Text>
      ) : !data ? (
        <View style={{ paddingVertical: 40, alignItems: "center" }}>
          <Spinner />
        </View>
      ) : (
        <>
          {data.canShare ? (
            <SettingsSection title={isDrive ? "Add members" : "Add people"}>
              <SettingsField
                placeholder="Email addresses"
                value={typed}
                onChangeText={setTyped}
                onSubmit={() => void send()}
              />
              <PickerRow
                title="Role"
                value={role}
                options={ROLES}
                onChange={(next) => setRole(next as ShareRole)}
              />
              {!isDrive && emails.length ? (
                <SettingsSwitchRow title="Notify people" value={notify} onValueChange={setNotify} />
              ) : null}
              {!isDrive && emails.length && notify ? (
                <SettingsField placeholder="Message" value={message} onChangeText={setMessage} />
              ) : null}
            </SettingsSection>
          ) : null}
          {data.canShare && emails.length ? (
            <Button
              title={busy ? "Sharing…" : isDrive ? "Add" : notify ? "Send" : "Share"}
              icon={isDrive ? "person.badge.plus" : "paperplane"}
              variant="primary"
              size="lg"
              disabled={busy}
              style={{ alignSelf: "stretch" }}
              onPress={() => void send()}
            />
          ) : null}
          <SettingsSection title={isDrive ? "Members" : "People with access"}>
            <PersonRow person={data.owner} you={you(data.owner)} trailing="Owner" />
            {!isDrive && data.drive.kind === "shared" ? (
              <SettingsCell>
                <View style={{ width: 32, alignItems: "center" }}>
                  <Icon name="person.2.fill" size={16} color="mutedForeground" />
                </View>
                <View style={{ flex: 1, paddingVertical: 8 }}>
                  <Text size="base" numberOfLines={1}>
                    Members of {data.drive.name}
                  </Text>
                  <Text size="body" color="mutedForeground">
                    {data.drive.memberCount} {data.drive.memberCount === 1 ? "person" : "people"}
                  </Text>
                </View>
                <Text size="sm" color="mutedForeground">
                  Shared drive
                </Text>
              </SettingsCell>
            ) : null}
            {data.people.map((entry) => {
              const self = you(entry);
              const editable = !entry.inheritedFrom && (data.canShare || (self && !isDrive));
              return (
                <PersonRow
                  key={entry.id}
                  person={entry}
                  you={self}
                  note={
                    entry.inheritedFrom
                      ? `Access from “${entry.inheritedFrom.name}”`
                      : entry.viaLink
                        ? "Opened the link"
                        : entry.userId
                          ? null
                          : "Hasn't signed in yet"
                  }
                  trailing={ROLE_LABEL[entry.role]}
                  onPress={editable && !busy ? () => editEntry(entry) : undefined}
                />
              );
            })}
          </SettingsSection>
          {!isDrive && !isMyDrive ? (
            <SettingsSection title="General access">
              <GeneralAccess
                sharing={data}
                onPress={data.canShare && !busy ? editLink : undefined}
              />
            </SettingsSection>
          ) : null}
        </>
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
