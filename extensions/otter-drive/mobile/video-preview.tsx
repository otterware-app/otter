import { errorText } from "@otter/extension-otter-drive/shared/hooks";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEvent } from "expo";
import { useVideoPlayer, VideoView } from "expo-video";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { documentStream, type VersionRef } from "./document.ts";
import { LoadingPreview, PreviewProblem } from "./preview-state.tsx";

// The stream headers carry the Drive session. Never enable the player's disk cache.
export function VideoPreview({ target, title }: { target: VersionRef; title: string }) {
  const client = useQueryClient();
  const query = documentStream(target);
  const source = useQuery(query);
  const retry = () => void client.resetQueries({ queryKey: query.queryKey, exact: true });
  if (source.isError) return <Unplayable description={errorText(source.error)} retry={retry} />;
  if (!source.data) return <LoadingPreview />;
  return <Video key={source.dataUpdatedAt} title={title} source={source.data} retry={retry} />;
}

function Video({
  title,
  source,
  retry,
}: {
  title: string;
  source: { url: string; headers: Record<string, string> };
  retry: () => void;
}) {
  const { bottom } = useSafeAreaInsets();
  const player = useVideoPlayer({ uri: source.url, headers: source.headers });
  const { status } = useEvent(player, "statusChange", { status: player.status });
  if (status === "error")
    return <Unplayable description="Check your connection and try again." retry={retry} />;
  return (
    <View style={{ flex: 1, paddingBottom: bottom, backgroundColor: "#000" }}>
      <VideoView
        player={player}
        nativeControls
        allowsPictureInPicture
        contentFit="contain"
        accessibilityLabel={title}
        style={{ flex: 1 }}
      />
    </View>
  );
}

function Unplayable({ description, retry }: { description: string; retry: () => void }) {
  return (
    <PreviewProblem title="Couldn't play this video" description={description} retry={retry} />
  );
}
