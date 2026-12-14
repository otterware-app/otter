import "vite-plus/test/config";
import * as NodeURL from "node:url";
import { defineConfig } from "vite-plus";

import { buildEnv } from "./build-env.ts";
import pkg from "./package.json" with { type: "json" };

const isExternal = (id: string) => id === "electron" || id.startsWith("electron/");

const shared = {
  format: "cjs",
  minify: true,
  alias: {
    "@otter/otter-desktop/extension-kit": NodeURL.fileURLToPath(
      new URL("./src/extension-kit.ts", import.meta.url),
    ),
  },
  outDir: "dist-electron",
  dts: false,
  sourcemap: true,
  outExtensions: () => ({ js: ".cjs" }),
  define: {
    __APP_VERSION__: JSON.stringify(process.env.OTTER_VERSION?.trim() || pkg.version),
    __GOOGLE_CLIENT_ID__: JSON.stringify(buildEnv("OTTER_GOOGLE_CLIENT_ID")),
    __GOOGLE_CLIENT_SECRET__: JSON.stringify(buildEnv("OTTER_GOOGLE_CLIENT_SECRET")),
    __MICROSOFT_CLIENT_ID__: JSON.stringify(buildEnv("OTTER_MICROSOFT_CLIENT_ID")),
  },
  deps: {
    alwaysBundle: (id: string) => !id.startsWith("node:") && !isExternal(id),
    neverBundle: isExternal,
    onlyBundle: false,
  },
} as const;

export default defineConfig({
  pack: [
    {
      ...shared,
      entry: ["src/main.ts"],
      clean: true,
      copy: {
        from: "../../extensions/browser/node_modules/electron-chrome-web-store/dist/chrome-web-store.preload.js",
      },
    },
    {
      ...shared,
      entry: ["src/backend.ts"],
      clean: false,
    },
    {
      // Sandboxed preloads must be self-contained, without shared runtime chunks.
      ...shared,
      entry: ["src/preload.ts"],
      clean: false,
      outputOptions: { codeSplitting: false },
    },
    {
      ...shared,
      entry: { "extensions-preload": "@otter/extension-browser/preload/extensions" },
      clean: false,
      outputOptions: { codeSplitting: false },
    },
  ],
});
