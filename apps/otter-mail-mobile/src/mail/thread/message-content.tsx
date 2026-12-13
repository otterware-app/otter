import { splitPlainQuote } from "@otter/client/mail/reply";
import type { MessageDetail } from "@otter/client/mail/types";
import { track } from "@otter/client/usage";
import { Button } from "@otter/ui-native/components/button";
import { Icon } from "@otter/ui-native/components/icon";
import { Text } from "@otter/ui-native/components/text";
import { alpha, typeStyle, useTheme } from "@otter/ui-native/theme";
import { useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";

import HTMLBody from "./html-body.tsx";
import { NativeMailTranslation, useTranslationSettings, type Translation } from "../translation.ts";

const emptyImages: Record<string, string> = {};

export function MessageContent({
  body,
  onLink,
  images,
  fullWidth,
  translationOpen,
  onDismiss,
  sourceText,
  onSelection,
}: {
  body: MessageDetail;
  onLink: (url: string) => Promise<void>;
  images?: Record<string, string>;
  fullWidth: boolean;
  translationOpen: boolean;
  onDismiss: () => void;
  sourceText: string;
  onSelection?: (text: string) => Promise<void>;
}) {
  const theme = useTheme();
  const [showQuote, setShowQuote] = useState(false);
  const translationSettings = useTranslationSettings().data;
  const [translated, setTranslated] = useState<Translation>();
  const [showOriginal, setShowOriginal] = useState(false);
  const changedLanguage =
    translated?.languages.join() !== translationSettings?.readLanguages.join();
  const translation =
    translated?.source === sourceText && !changedLanguage && translationSettings?.autoTranslate
      ? translated
      : undefined;
  const [text, quote] = splitPlainQuote((body.bodyText ?? "").replace(/\r\n/g, "\n"));
  return (
    <>
      {translation && (
        <TranslationBanner
          translation={translation}
          showOriginal={showOriginal}
          onToggle={() => {
            void onSelection?.("");
            setShowOriginal((value) => !value);
          }}
        />
      )}
      <View style={{ marginTop: 12, paddingHorizontal: fullWidth ? 0 : 20 }}>
        {translation && !showOriginal ? (
          <PlainText key="translation" text={translation.text} onSelection={onSelection} />
        ) : body.bodyHtml ? (
          <HTMLBody
            html={body.bodyHtml}
            light={theme.scheme === "light"}
            colors={{
              foreground: theme.colors.foreground,
              link: theme.colors.primary,
              border: theme.colors.border,
            }}
            inlineImages={images ?? emptyImages}
            onLink={onLink}
            onSelection={onSelection}
            dom={{
              matchContents: true,
              containerStyle: { width: "100%" },
              scrollEnabled: false,
              automaticallyAdjustContentInsets: false,
              allowFileAccess: false,
              allowFileAccessFromFileURLs: false,
            }}
          />
        ) : (
          <PlainText
            key="original"
            text={showQuote ? (body.bodyText ?? text) : text || body.snippet}
            onSelection={onSelection}
          />
        )}
        {(translationOpen || (translationSettings?.autoTranslate && !body.bodyHtml)) && (
          <NativeMailTranslation
            style={styles.translationAnchor}
            pointerEvents="none"
            text={sourceText}
            presented={translationOpen}
            automatic={Boolean(translationSettings?.autoTranslate && !body.bodyHtml)}
            languages={translationSettings?.readLanguages ?? []}
            onDismiss={onDismiss}
            onTranslated={({ nativeEvent }) => {
              track("plugin_used", { plugin: "translation", action: "translate" });
              void onSelection?.("");
              setShowOriginal(false);
              setTranslated(nativeEvent);
            }}
          />
        )}
        {!body.bodyHtml && quote ? (
          <Button
            title={showQuote ? "Hide quoted text" : "Show quoted text"}
            variant="ghost"
            size="sm"
            onPress={() => {
              void onSelection?.("");
              setShowQuote(!showQuote);
            }}
          />
        ) : null}
      </View>
    </>
  );
}

/** As on the Mac and the web: what the message was translated from, and the way back. */
function TranslationBanner({
  translation: { from, to },
  showOriginal,
  onToggle,
}: {
  translation: Translation;
  showOriginal: boolean;
  onToggle: () => void;
}) {
  const theme = useTheme();
  return (
    <View
      style={[
        styles.translation,
        { backgroundColor: theme.colors.card, borderColor: alpha(theme.colors.border, 0.6) },
      ]}
    >
      <Icon name="translate" size={16} color="mutedForeground" />
      <Text size="sm" color="mutedForeground" style={{ flex: 1 }}>
        {showOriginal ? `This message is in ${from}.` : `Translated from ${from} to ${to}.`}
      </Text>
      <Button
        title={showOriginal ? `Translate to ${to}` : "Show Original"}
        size="sm"
        onPress={onToggle}
      />
    </View>
  );
}

/** A plain-text body as UIKit draws one: selectable, its links, phone numbers and addresses the system's. */
function PlainText({ text, onSelection }: { text: string; onSelection?: (text: string) => void }) {
  const theme = useTheme();
  return (
    <TextInput
      value={text}
      editable={false}
      multiline
      scrollEnabled={false}
      dataDetectorTypes={["link", "phoneNumber", "address"]}
      onSelectionChange={
        onSelection &&
        (({ nativeEvent: { selection } }) =>
          onSelection(text.slice(selection.start, selection.end).slice(0, 4000)))
      }
      style={[
        typeStyle(theme, "lg", "regular"),
        { lineHeight: 23, padding: 0, color: theme.colors.foreground },
      ]}
    />
  );
}

const styles = StyleSheet.create({
  translationAnchor: { position: "absolute", width: 1, height: 1 },
  translation: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 44,
    marginTop: 12,
    marginHorizontal: 20,
    paddingVertical: 6,
    paddingRight: 6,
    paddingLeft: 14,
    borderRadius: 16,
    borderCurve: "continuous",
    borderWidth: 1,
  },
});
