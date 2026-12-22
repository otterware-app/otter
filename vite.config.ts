import "vite-plus/test/config";
import { testKits } from "./scripts/extension-aliases.ts";
import { defineConfig } from "vite-plus";

const schemaRestrictions = [{ group: ["zod", "zod/**"], message: "Use effect/Schema." }];

export default defineConfig({
  resolve: { alias: testKits },
  test: {
    environment: "node",
    exclude: ["**/node_modules/**", "**/dist/**", "**/dist-electron/**", "**/.build/**"],
  },
  staged: {
    "*": "vp fmt --no-error-on-unmatched-pattern",
  },
  fmt: {
    ignorePatterns: [
      "dist",
      "dist-electron",
      "release",
      "node_modules",
      "pnpm-lock.yaml",
      "*.tsbuildinfo",
      "native/*/.build/**",
      "apps/*-mobile/ios/**",
      "apps/*-mobile/android/**",
      "apps/*-mobile/.expo/**",
      "apps/*-mobile/expo-env.d.ts",
      "apps/otter-drive-server/src/routeTree.gen.ts",
    ],
    sortPackageJson: {},
  },
  lint: {
    ignorePatterns: [
      "dist",
      "dist-electron",
      "release",
      "node_modules",
      "native/*/.build/**",
      "apps/*-mobile/ios/**",
      "apps/*-mobile/android/**",
      "apps/*-mobile/.expo/**",
      "apps/*-mobile/expo-env.d.ts",
      "apps/otter-drive-server/src/routeTree.gen.ts",
    ],
    plugins: ["eslint", "oxc", "react", "unicorn", "typescript"],
    categories: {
      correctness: "warn",
      suspicious: "warn",
      perf: "warn",
    },
    rules: {
      "unicorn/no-array-sort": "off",
      "unicorn/consistent-function-scoping": "off",
      "oxc/no-map-spread": "off",
      "react-in-jsx-scope": "off",
      "react-hooks/exhaustive-deps": "off",
      "eslint/no-shadow": "off",
      "eslint/no-await-in-loop": "off",
      "eslint/no-underscore-dangle": "off",
      // Catches the extremes. Where splitting would read worse, disable it there and say why.
      "eslint/complexity": ["error", 30],
      "typescript/no-explicit-any": "error",
      "typescript/ban-ts-comment": "error",
      "eslint/no-restricted-imports": [
        "error",
        {
          paths: [{ name: "radix-ui", message: "Use @otter/ui's components (Base UI)." }],
          patterns: [
            ...schemaRestrictions,
            { group: ["@radix-ui/*"], message: "Use @otter/ui's components (Base UI)." },
            { group: ["**/components/ui/*"], message: "UI components are in @otter/ui." },
          ],
        },
      ],
    },
    overrides: [
      {
        files: ["**/*.test.{ts,tsx}", "**/test/**", "**/fake/**"],
        rules: {
          "eslint/complexity": "off",
          "typescript/no-explicit-any": "off",
        },
      },
      {
        files: ["extensions/**/*.{ts,tsx}"],
        rules: {
          "eslint/no-restricted-imports": [
            "error",
            {
              paths: [
                {
                  name: "@otter/core",
                  message: "Import from @otter/core/extension-kit.",
                },
                { name: "radix-ui", message: "Use @otter/ui's components (Base UI)." },
              ],
              patterns: [
                ...schemaRestrictions,
                {
                  group: [
                    "~/*",
                    "**/apps/**",
                    "**/packages/**",
                    "@otter/otter-web/*",
                    "!@otter/otter-web/extension-kit",
                    "!@otter/otter-web/extension-kit/*",
                    "!@otter/otter-web/extension-kit/**",
                    "@otter/otter-desktop/*",
                    "!@otter/otter-desktop/extension-kit",
                  ],
                  message:
                    "Extensions use the app through @otter/core/extension-kit, @otter/otter-web/extension-kit or @otter/otter-desktop/extension-kit.",
                },
                { group: ["@radix-ui/*"], message: "Use @otter/ui's components (Base UI)." },
              ],
            },
          ],
        },
      },
      {
        // What an extension's halves share (its calls, its forms' state): a phone's half imports it too.
        files: ["extensions/*/shared/**/*.ts"],
        rules: {
          "eslint/no-restricted-globals": [
            "error",
            ...["window", "document", "navigator", "location", "localStorage"].map((name) => ({
              name,
              message:
                "An extension's shared files run in React Native too: ask @otter/client's host.",
            })),
          ],
          "eslint/no-restricted-imports": [
            "error",
            {
              paths: [{ name: "@otter/core", message: "Import from @otter/core/extension-kit." }],
              patterns: [
                ...schemaRestrictions,
                {
                  group: [
                    "~/*",
                    "**/apps/**",
                    "**/packages/**",
                    "@otter/otter-web/*",
                    "@otter/otter-desktop/*",
                    "@otter/ui/*",
                    "react-dom",
                    "react-native",
                  ],
                  message:
                    "An extension's shared files draw nothing: they reach the app through @otter/client.",
                },
              ],
            },
          ],
        },
      },
      {
        files: ["packages/client/**/*.{ts,tsx}", "extensions/*/client/**/*.{ts,tsx}"],
        rules: {
          "eslint/no-restricted-globals": [
            "error",
            ...[
              "window",
              "document",
              "navigator",
              "location",
              "history",
              "localStorage",
              "sessionStorage",
            ].map((name) => ({
              name,
              message: "@otter/client runs in React Native too: ask the host (src/host.ts).",
            })),
          ],
          "eslint/no-restricted-imports": [
            "error",
            {
              paths: [
                {
                  name: "react-dom",
                  message: "@otter/client runs in React Native too.",
                },
                {
                  name: "react-native",
                  message: "@otter/client runs in a browser too.",
                },
              ],
              patterns: [
                ...schemaRestrictions,
                {
                  group: ["react-dom/*", "@otter/ui/*", "~/*", "**/apps/**"],
                  message: "@otter/client draws nothing and belongs to no app.",
                },
              ],
            },
          ],
        },
      },
      {
        files: [
          "apps/*-mobile/**/*.{ts,tsx}",
          "packages/mobile/**/*.{ts,tsx}",
          "packages/ui-native/**/*.{ts,tsx}",
          "extensions/*/mobile/**/*.{ts,tsx}",
        ],
        rules: {
          "eslint/no-restricted-globals": [
            "error",
            ...["document", "localStorage", "sessionStorage"].map((name) => ({
              name,
              message: "React Native has no DOM.",
            })),
          ],
          "eslint/no-restricted-imports": [
            "error",
            {
              paths: [{ name: "react-dom", message: "React Native has no DOM." }],
              patterns: [
                ...schemaRestrictions,
                {
                  group: ["react-dom/*", "@otter/ui/*", "@base-ui/*", "lucide-react"],
                  message: "The iPhone apps draw with @otter/ui-native.",
                },
              ],
            },
          ],
        },
      },
    ],
  },
});
