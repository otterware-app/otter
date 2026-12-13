import { errorText, useDriveStatus } from "@otter/extension-otter-drive/shared/hooks";
import { useTheme } from "@otter/ui-native/theme";
import { Stack, useLocalSearchParams } from "expo-router";

import { previewTarget, type DocumentRef } from "./document.ts";
import { DocumentPreview } from "./document-preview.tsx";
import { DocumentTitle, DocumentToolbar } from "./document-toolbar.tsx";
import { LoadingPreview, PreviewProblem } from "./preview-state.tsx";
import { useDocument } from "./use-document.ts";
import { useDriveOwner } from "./use-drive.ts";
import { VideoPreview } from "./video-preview.tsx";

export function DocumentScreen() {
  const { id, folder } = useLocalSearchParams<{ id: string; folder?: string }>();
  const owner = useDriveOwner();
  const status = useDriveStatus();
  if (status.isError)
    return (
      <PreviewProblem
        title="Couldn't open this document"
        description={errorText(status.error)}
        retry={() => void status.refetch()}
      />
    );
  if (status.isPending) return <LoadingPreview />;
  if (!status.data.connected)
    return (
      <PreviewProblem
        title="Couldn't open this document"
        description="Sign in to Otter to use Otter Drive."
      />
    );
  if (!owner) return <LoadingPreview />;
  if (!id) return <PreviewProblem title="Document not found" />;
  const document = { owner, id, folderId: folder };
  return <Document key={JSON.stringify(document)} resource={document} />;
}

function Document({ resource }: { resource: DocumentRef }) {
  const theme = useTheme();
  const { document, error, retry, version, versions, choose, promote } = useDocument(resource);
  if (!document)
    return error ? (
      <PreviewProblem
        title="Couldn't open this document"
        description={errorText(error)}
        retry={retry}
      />
    ) : (
      <LoadingPreview />
    );
  const preview = previewTarget(resource, document, version);
  return (
    <>
      <Stack.Screen
        options={{
          title: document.title,
          // An embedded page can paint any color behind a transparent title.
          headerTransparent: false,
          headerStyle: { backgroundColor: theme.colors.canvas },
        }}
      />
      <Stack.Title asChild>
        <DocumentTitle a={document} version={version} />
      </Stack.Title>
      <DocumentToolbar
        a={document}
        folderId={resource.folderId}
        version={version}
        versions={versions}
        choose={choose}
        promote={promote}
      />
      {!preview ? (
        <PreviewProblem
          title="No preview yet"
          description="This document has no published version."
        />
      ) : preview.video ? (
        <VideoPreview key={preview.target.version} title={document.title} target={preview.target} />
      ) : (
        <DocumentPreview
          key={preview.target.version}
          title={document.title}
          target={preview.target}
        />
      )}
    </>
  );
}
