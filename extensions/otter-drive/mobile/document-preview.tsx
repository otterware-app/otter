import type { DrivePreview } from "@otter/extension-otter-drive/shared/api";
import { captureDriveSession, errorText } from "@otter/extension-otter-drive/shared/hooks";
import { Markdown } from "@otter/ui-native/components/markdown";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Image } from "expo-image";
import * as WebBrowser from "expo-web-browser";
import { useState } from "react";
import { ScrollView, View } from "react-native";

import { SourceText } from "@otter/otter-agents-mobile/extension-kit/files/source-text";
import { documentPreview, type VersionRef } from "./document.ts";
import { pageVisit, type Page } from "./pages.ts";
import { LoadingPreview, PreviewProblem, Truncated } from "./preview-state.tsx";
import { DelimitedTable, Workbook } from "./table-preview.tsx";
import { VideoPreview } from "./video-preview.tsx";
import { WebPreview } from "./web-preview.tsx";

export function DocumentPreview({ target, title }: { target: VersionRef; title: string }) {
  const client = useQueryClient();
  const start = () => pageVisit(client, target, captureDriveSession(client));
  const [visit, setVisit] = useState(start);
  const [shown, setShown] = useState<DrivePreview | null>(null);
  const { opened } = visit;
  const query = documentPreview(target);
  const preview = useQuery({ ...query, enabled: !opened });
  const retry = () => {
    if (!visit.current()) return;
    visit.forget();
    setVisit(start());
    setShown(null);
    void client.resetQueries({ queryKey: query.queryKey, exact: true });
  };

  if (opened)
    return (
      <WebPreview
        key="restored"
        title={title}
        url={opened.href}
        retry={retry}
        loaded={(page) => {
          // An expired cookie loads the content host's error instead.
          if (page.type !== opened.type) retry();
        }}
      />
    );
  // Keep the first fresh preview for the lifetime of this immutable version. A renewed
  // link mustn't reload a page or reset the reader's scroll position.
  const data = shown ?? (!preview.isStale ? preview.data : undefined);
  if (!shown && data) setShown(data);
  if (data)
    return (
      <PreviewContent
        data={data}
        target={target}
        title={title}
        retry={retry}
        loaded={(url, page) => visit.remember(url, page)}
      />
    );
  if (!preview.isError && (preview.isPending || preview.isFetching)) return <LoadingPreview />;
  return (
    <PreviewProblem
      title="Couldn't load the preview"
      description={preview.isError ? errorText(preview.error) : CHECK_CONNECTION}
      retry={retry}
    />
  );
}

const CHECK_CONNECTION = "Check your connection and try again.";

function PreviewContent({
  data,
  target,
  title,
  retry,
  loaded,
}: {
  data: DrivePreview;
  target: VersionRef;
  title: string;
  retry: () => void;
  loaded: (url: string, page: Page) => void;
}) {
  switch (data.kind) {
    case "markdown":
    case "text":
      return <TextContent data={data} />;
    case "table":
      return (
        <DelimitedTable
          text={data.text}
          delimiter={data.delimiter ?? ","}
          truncated={data.truncated}
        />
      );
    case "workbook":
      return <Workbook sheets={data.sheets} truncated={data.truncated} />;
    case "image":
      return <Picture key={data.url} title={title} preview={data} retry={retry} />;
    case "video":
      return <VideoPreview title={title} target={target} />;
    case "frame":
      return (
        <WebPreview
          key="preview"
          title={title}
          url={data.url}
          retry={retry}
          loaded={(page) => loaded(data.url, page)}
        />
      );
  }
}

function TextContent({ data }: { data: Extract<DrivePreview, { text: string }> }) {
  return (
    <View style={{ flex: 1 }}>
      {data.truncated ? <Truncated /> : null}
      {data.kind === "text" ? (
        <SourceText text={data.text} wrap line={null} />
      ) : (
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={{ paddingHorizontal: 18, paddingTop: 12, paddingBottom: 40 }}
        >
          <Markdown markdown={data.text} selectable onLink={openLink} />
        </ScrollView>
      )}
    </View>
  );
}

function openLink(href: string) {
  if (/^https?:/i.test(href)) void WebBrowser.openBrowserAsync(href);
}

function Picture({
  title,
  preview,
  retry,
}: {
  title: string;
  preview: Extract<DrivePreview, { kind: "image" }>;
  retry: () => void;
}) {
  const [failed, setFailed] = useState(false);
  if (failed)
    return (
      <PreviewProblem
        title="Couldn't load the preview"
        description={CHECK_CONNECTION}
        retry={retry}
      />
    );
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      maximumZoomScale={4}
      centerContent
      contentContainerStyle={{ flexGrow: 1 }}
    >
      <Image
        source={{ uri: preview.url }}
        cachePolicy="none"
        contentFit="contain"
        accessibilityLabel={title}
        onError={() => setFailed(true)}
        style={{ flex: 1, minHeight: 300 }}
      />
    </ScrollView>
  );
}
