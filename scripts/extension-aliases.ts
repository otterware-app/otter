import { fileURLToPath } from "node:url";

const app = (path: string) => fileURLToPath(new URL("../apps/" + path, import.meta.url));

export const rendererKits = [
  {
    find: /^@otter\/otter-web\/extension-kit$/,
    replacement: app("otter-web/src/main/extensions/kit.ts"),
  },
  { find: "@otter/otter-web/extension-kit", replacement: app("otter-web/src/main") },
];
export const testKits = [
  ...rendererKits,
  {
    find: "@otter/otter-desktop/extension-kit",
    replacement: app("otter-desktop/src/extension-kit.ts"),
  },
  { find: "@otter/otter-mail-mobile/extension-kit", replacement: app("otter-mail-mobile/src") },
  { find: "@otter/otter-agents-mobile/extension-kit", replacement: app("otter-agents-mobile/src") },
];
