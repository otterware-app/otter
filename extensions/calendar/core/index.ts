import type { CoreExtension } from "@otter/runtime/extensions";
import { manifest } from "../manifest.ts";
import { runs } from "@otter/runtime/modules";
import { calendarTools } from "./tools.ts";
import { operations } from "./invites/operations.ts";

export default {
  manifest,
  operations,
  activate({ registerTools }) {
    registerTools(calendarTools, () => runs("calendar"));
  },
} satisfies CoreExtension;
