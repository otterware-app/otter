import type { CoreExtension } from "@otter/runtime/extensions";
import { manifest } from "../manifest.ts";
import { runs } from "@otter/runtime/modules";
import { mailTools } from "./tools/index.ts";

export default {
  manifest,
  activate({ registerTools }) {
    registerTools(mailTools, () => runs("mail"));
  },
} satisfies CoreExtension;
