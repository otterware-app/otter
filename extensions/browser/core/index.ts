import type { CoreExtension } from "@otter/runtime/extensions";
import { manifest } from "../manifest.ts";
import { browserTools, hasBrowser } from "./tools.ts";

export default {
  manifest,
  activate({ registerTools }) {
    registerTools(browserTools, hasBrowser);
  },
} satisfies CoreExtension;
