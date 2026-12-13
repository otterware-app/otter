import {
  formatAddressEntry,
  parseAddressEntry,
  splitAddressList,
} from "@otter/client/mail/address";
import { useDebouncedValue, useSuggestContacts } from "@otter/client/mail/hooks";
import { Icon } from "@otter/ui-native/components/icon";
import { Text } from "@otter/ui-native/components/text";
import { typeStyle, useTheme } from "@otter/ui-native/theme";
import { useState } from "react";
import { Pressable, StyleSheet, TextInput, View } from "react-native";

import type { DraftFields } from "../draft-recovery.ts";

export function SenderField({
  from,
  choose,
  disabled,
}: {
  from: { address: string; unavailable: boolean };
  choose?: () => void;
  disabled: boolean;
}) {
  const theme = useTheme();
  return (
    <View style={[styles.field, { borderColor: theme.colors.border }]}>
      <Text size="lg" color="mutedForeground" style={[styles.fieldLabel, styles.fromLabel]}>
        From
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`From, ${from.address}`}
        onPress={choose}
        disabled={!choose || disabled}
        style={styles.sender}
      >
        <Text
          size="lg"
          style={{ flexShrink: 1 }}
          numberOfLines={1}
          color={from.unavailable ? "error" : "foreground"}
        >
          {from.address}
        </Text>
        {choose && <Icon name="chevron.up.chevron.down" size={10} color="mutedForeground" />}
      </Pressable>
    </View>
  );
}

export function Recipients({
  fields,
  disabled,
  update,
}: {
  fields: Pick<DraftFields, "to" | "cc" | "bcc">;
  disabled: boolean;
  update: (change: Partial<DraftFields>) => void;
}) {
  const [cc, revealCc] = useState(Boolean(fields.cc));
  const [bcc, revealBcc] = useState(Boolean(fields.bcc));
  const showCc = cc || Boolean(fields.cc);
  const showBcc = bcc || Boolean(fields.bcc);
  return (
    <>
      <RecipientField
        title="To"
        value={fields.to}
        change={(to) => update({ to })}
        disabled={disabled}
      />
      {showCc && (
        <RecipientField
          title="Cc"
          value={fields.cc}
          change={(cc) => update({ cc })}
          disabled={disabled}
        />
      )}
      {showBcc && (
        <RecipientField
          title="Bcc"
          value={fields.bcc}
          change={(bcc) => update({ bcc })}
          disabled={disabled}
        />
      )}
      {(!showCc || !showBcc) && (
        <View style={styles.accessories}>
          {!showCc && (
            <Pressable
              accessibilityRole="button"
              hitSlop={8}
              disabled={disabled}
              onPress={() => revealCc(true)}
            >
              <Text size="md" color="mutedForeground">
                Cc
              </Text>
            </Pressable>
          )}
          {!showBcc && (
            <Pressable
              accessibilityRole="button"
              hitSlop={8}
              disabled={disabled}
              onPress={() => revealBcc(true)}
            >
              <Text size="md" color="mutedForeground">
                Bcc
              </Text>
            </Pressable>
          )}
        </View>
      )}
    </>
  );
}

function RecipientField({
  title,
  value,
  change,
  disabled,
}: {
  title: string;
  value: string;
  change: (value: string) => void;
  disabled: boolean;
}) {
  const theme = useTheme();
  const [focused, setFocused] = useState(false);
  const [input, setInput] = useState("");
  const entry = input && (value === input || value.endsWith(`, ${input}`)) ? input : "";
  const recipients = [
    ...new Map(
      splitAddressList(entry ? value.slice(0, -entry.length) : value).map((address) => [
        parseAddressEntry(address).email.toLowerCase(),
        address,
      ]),
    ).values(),
  ];
  const needle = useDebouncedValue(entry.trim(), 220);
  const contacts = useSuggestContacts(
    needle,
    focused && needle.length > 1 && !needle.includes("<"),
  );

  function changeEntry(next: string) {
    const complete =
      /,\s*$/.test(next) &&
      !splitAddressList(next).some((token) => !parseAddressEntry(token).email.includes("@"));
    setInput(complete ? "" : next);
    change([...recipients, next].filter(Boolean).join(", "));
  }

  return (
    <View>
      <View style={[styles.field, styles.recipientField, { borderColor: theme.colors.border }]}>
        <Text size="lg" color="mutedForeground" style={[styles.fieldLabel, { marginTop: 10 }]}>
          {title}
        </Text>
        <View style={{ flex: 1 }}>
          {recipients.length > 0 && (
            <View style={styles.recipientChips}>
              {recipients.map((recipient, index) => {
                const { name, email } = parseAddressEntry(recipient);
                return (
                  <Pressable
                    key={email.toLowerCase()}
                    accessibilityRole="button"
                    accessibilityLabel={`Remove ${name || email}`}
                    disabled={disabled}
                    onPress={() =>
                      change(
                        [...recipients.filter((_, at) => at !== index), entry]
                          .filter(Boolean)
                          .join(", "),
                      )
                    }
                    style={[styles.recipientChip, { borderColor: theme.colors.border }]}
                  >
                    <Text size="md" numberOfLines={1} style={{ flexShrink: 1 }}>
                      {name || email}
                    </Text>
                    <Icon name="xmark" size={10} weight="bold" />
                  </Pressable>
                );
              })}
            </View>
          )}
          <TextInput
            accessibilityLabel={title}
            placeholder="Add recipient"
            placeholderTextColor={theme.colors.mutedForeground}
            value={entry}
            onChangeText={changeEntry}
            onFocus={() => setFocused(true)}
            onBlur={() => {
              setFocused(false);
              if (parseAddressEntry(entry).email.includes("@")) setInput("");
            }}
            onSubmitEditing={() => {
              if (parseAddressEntry(entry).email.includes("@")) setInput("");
            }}
            submitBehavior="submit"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="email-address"
            textContentType="emailAddress"
            returnKeyType="done"
            autoFocus={title === "To" && !value}
            editable={!disabled}
            style={[
              typeStyle(theme, "lg"),
              { color: theme.colors.foreground, minHeight: 40, paddingVertical: 9 },
            ]}
          />
        </View>
      </View>
      {focused &&
        needle === entry.trim() &&
        needle.length > 1 &&
        contacts.data?.slice(0, 4).map((contact) => (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${contact.name}, ${contact.email}`}
            key={contact.email}
            disabled={disabled}
            style={[styles.contact, { borderColor: theme.colors.border }]}
            onPress={() => {
              change([...recipients, formatAddressEntry(contact.name, contact.email)].join(", "));
              setInput("");
            }}
          >
            <Text size="base">{contact.name || contact.email}</Text>
            {contact.name && (
              <Text color="mutedForeground" size="sm">
                {contact.email}
              </Text>
            )}
          </Pressable>
        ))}
    </View>
  );
}
const styles = StyleSheet.create({
  field: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 54,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  fieldLabel: { width: 54 },
  fromLabel: { marginBottom: 8 },
  recipientField: { alignItems: "flex-start", minHeight: 48, paddingBottom: 6 },
  recipientChips: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 6 },
  recipientChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: 16,
    borderWidth: 1,
    maxWidth: "100%",
    paddingVertical: 7,
    paddingHorizontal: 10,
  },
  sender: {
    flex: 1,
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    marginBottom: 8,
  },
  accessories: { flexDirection: "row", justifyContent: "flex-end", gap: 8 },
  contact: {
    marginLeft: 53,
    paddingVertical: 7,
    gap: 2,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
});
