import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import { rendererKits } from "../../scripts/extension-aliases.ts";
import * as NodeURL from "node:url";
import "vite-plus/test/config";
import { defineConfig, type Plugin } from "vite-plus";

import pkg from "./package.json" with { type: "json" };
import { releaseChannel } from "../../packages/shared/src/release-channel";
import { thirdPartyLicensesPlugin } from "../../scripts/lib/third-party-licenses";

const port = Number(process.env.PORT ?? 5833);

const devDemo = Boolean(
  process.env.OTTER_DEMO_MAILBOXES && process.env.VITE_RELAY_URL?.startsWith("http://localhost:"),
);

/** The demo's mailboxes and agents, for the backend to add: from the dev server only, never in a build. */
function demoMailboxes(): Plugin {
  return {
    name: "otter-demo-mailboxes",
    apply: "serve",
    configureServer(server) {
      // A :fake run connects them too.
      server.middlewares.use("/__dev/demo-agents", (_req, res) => {
        res.setHeader("Content-Type", "application/json");
        res.end(process.env.OTTER_DEMO_AGENTS ?? "{}");
      });
      if (!devDemo) return;
      server.middlewares.use("/__dev/demo-mailboxes", (_req, res) => {
        res.setHeader("Content-Type", "application/json");
        res.end(process.env.OTTER_DEMO_MAILBOXES);
      });
    },
  };
}

export default defineConfig(({ command }) => ({
  // Built files are loaded by the Electron shell (ottermail://app/) and served
  // at otter.otterware.app by the site Worker, both from the root. Absolute
  // paths, so a page loaded at a deep route (/you@gmail.com/INBOX/…) finds them.
  base: "/",
  plugins: [
    {
      name: "otter-build-icons",
      transformIndexHtml(html) {
        const channel =
          command === "serve" ? "dev" : releaseChannel(process.env.OTTER_VERSION || pkg.version);
        return channel === "stable"
          ? html
          : html.replace(
              /href="\/(favicon\.(?:ico|svg)|apple-touch-icon\.png)"/g,
              `href="/icons/${channel}/$1"`,
            );
      },
    },
    {
      name: "otter-preload-startup",
      apply: "build",
      transformIndexHtml: {
        order: "post",
        handler(html, ctx) {
          if (!ctx.bundle) return html;
          const byFile = new Map<
            string,
            { fileName: string; imports?: string[]; facadeModuleId?: string | null }
          >();
          for (const item of Object.values(ctx.bundle)) {
            if (item.type === "chunk") byFile.set(item.fileName, item);
          }
          const roots = [...byFile.values()].filter(
            (chunk) =>
              chunk.facadeModuleId?.endsWith("/src/main/app.tsx") ||
              chunk.facadeModuleId?.endsWith("/src/main/client-host.ts"),
          );
          const preloads = new Set<string>();
          const visit = (fileName: string) => {
            if (preloads.has(fileName)) return;
            preloads.add(fileName);
            const chunk = byFile.get(fileName);
            for (const dep of chunk?.imports ?? []) visit(dep);
          };
          for (const root of roots) visit(root.fileName);
          const tags = [...preloads]
            .filter((file) => !html.includes(`/${file}`))
            .map((file) => `    <link rel="modulepreload" crossorigin href="/${file}">`)
            .join("\n");
          return tags ? html.replace("</head>", `${tags}\n  </head>`) : html;
        },
      },
    },
    demoMailboxes(),
    thirdPartyLicensesPlugin({
      bundleName: "otter-web",
      configFile: new URL("../../third-party-licenses.config.json", import.meta.url),
      packageManifests: [
        { bundle: "otter-web", path: new URL("./package.json", import.meta.url) },
        {
          bundle: "otter-desktop",
          path: new URL("../otter-desktop/package.json", import.meta.url),
        },
      ],
    }),
    react(),
    babel({ presets: [reactCompilerPreset()] }),
    tailwindcss(),
  ],
  define: {
    __APP_DISPLAY_NAME__: JSON.stringify("Otter"),
    __APP_VERSION__: JSON.stringify(process.env.OTTER_VERSION?.trim() || pkg.version),
    __DEMO__: JSON.stringify(process.env.VITE_DEMO === "1"),
    __DEV_DEMO__: JSON.stringify(command === "serve" && devDemo),
    __ERROR_REPORTS__: JSON.stringify(
      command === "build" || process.env.OTTER_ERROR_REPORTS === "1",
    ),
    // PostHog's public project key, from the release workflow: a dev run logs events instead.
    __USAGE_KEY__: JSON.stringify(
      command === "build" ? (process.env.OTTER_POSTHOG_KEY?.trim() ?? "") : "",
    ),
    __USAGE_HOST__: JSON.stringify(
      process.env.OTTER_POSTHOG_HOST?.trim() || "https://eu.i.posthog.com",
    ),
  },
  resolve: {
    alias: [
      { find: "~", replacement: NodeURL.fileURLToPath(new URL("./src", import.meta.url)) },
      ...rendererKits,
    ],
    dedupe: ["react", "react-dom", "@tanstack/react-query", "@tanstack/react-router"],
  },
  worker: { format: "es" },
  optimizeDeps: { exclude: ["@sqlite.org/sqlite-wasm"] },
  server: {
    port,
    strictPort: true,
    host: "localhost",
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: true,
    rollupOptions: {
      input: {
        "todoist-callback": NodeURL.fileURLToPath(
          new URL("./todoist-callback/index.html", import.meta.url),
        ),
        main: NodeURL.fileURLToPath(new URL("./index.html", import.meta.url)),
      },
      output: {
        // The groups below move modules out of their importers' chunks. main/index.tsx installs the
        // web bridge before the app's modules, which read it as they load, so they must still run in
        // the order they're imported.
        strictExecutionOrder: true,
        codeSplitting: {
          minSize: 50_000,
          groups: [
            {
              name: "vendor-react",
              test: /[\\/]node_modules[\\/](react|react-dom|scheduler|@tanstack|zustand)[\\/]/,
              priority: 20,
            },
            {
              name: "vendor-ui",
              test: /[\\/]node_modules[\\/](@base-ui|lucide-react|@floating-ui)[\\/]/,
              priority: 15,
            },
            {
              // Consolidate shared startup modules imported by 2+ chunks into one chunk instead of
              // 25+ tiny micro-chunks, while keeping heavy on-demand chunks strictly separate.
              name: "app-shared",
              minShareCount: 2,
              test(id) {
                if (
                  /[\\/]node_modules[\\/](@tiptap|prosemirror|orderedmap|rope-sequence|w3c-keyname|linkifyjs|pdfjs-dist|@e965[\\/]xlsx|libphonenumber-js|@sqlite\.org)[\\/]/.test(
                    id,
                  )
                ) {
                  return false;
                }
                if (
                  /[\\/](packages[\\/](core|runtime)|extensions[\\/][^\\/]+[\\/]core)[\\/]/.test(
                    id,
                  ) ||
                  /[\\/]extensions[\\/]mail[\\/]ui[\\/](compose[\\/](new-message|draft-editor)|pdf-viewer)/.test(
                    id,
                  ) ||
                  /[\\/]apps[\\/]otter-web[\\/](index\.html|todoist-callback|src[\\/](web[\\/]|main[\\/](index\.tsx|settings[\\/]|onboarding[\\/]|editor[\\/])))/.test(
                    id,
                  )
                ) {
                  return false;
                }
                return true;
              },
              priority: 5,
            },
          ],
        },
      },
    },
  },
}));
