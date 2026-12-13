import { WebView } from "@expo/dom-webview";
import { Spinner } from "@otter/ui-native/components/spinner";
import { useTheme } from "@otter/ui-native/theme";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";

import type { Page } from "./pages.ts";
import { PreviewProblem } from "./preview-state.tsx";

const READY = "otter-drive:ready";
const LOADED = `window === window.top && window.ReactNativeWebView.postMessage("${READY}\\n" + document.contentType); true;`;

export function WebPreview({
  title,
  url,
  retry,
  loaded,
}: {
  title: string;
  url: string;
  retry: () => void;
  loaded: (page: Page) => void;
}) {
  const theme = useTheme();
  const [state, setState] = useState<"opening" | "ready" | "failed">("opening");
  const waiting = useRef(true);
  useLayoutEffect(() => {
    waiting.current = true;
    return () => {
      waiting.current = false;
    };
  }, []);
  useEffect(() => {
    if (state !== "opening") return;
    const timer = setTimeout(() => {
      if (!waiting.current) return;
      waiting.current = false;
      setState("failed");
    }, 20_000);
    return () => clearTimeout(timer);
  }, [state]);

  if (state === "failed")
    return (
      <PreviewProblem
        title="Couldn't open this document"
        description="Check your connection and try again."
        retry={retry}
      />
    );
  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.canvas }}>
      <WebView
        source={{ uri: url }}
        accessibilityLabel={title}
        injectedJavaScript={LOADED}
        onMessage={({ nativeEvent }) => {
          const [said, type] = nativeEvent.data.split("\n");
          if (said !== READY || !type || !waiting.current) return;
          waiting.current = false;
          setState("ready");
          // Only the native view supplies the address to restore. The page can post arbitrary data.
          loaded({ href: nativeEvent.url, type });
        }}
        onContentProcessDidTerminate={() => {
          waiting.current = false;
          setState("failed");
        }}
        contentInsetAdjustmentBehavior="automatic"
        style={{ flex: 1, backgroundColor: "#fff" }}
      />
      {state === "opening" ? (
        <View
          style={{
            ...StyleSheet.absoluteFill,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: theme.colors.canvas,
          }}
        >
          <Spinner />
        </View>
      ) : null}
    </View>
  );
}
