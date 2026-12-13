import type { CoreExtension } from "@otter/runtime/extensions";
import { manifest } from "../manifest.ts";
import { operations } from "./operations.ts";

export default { manifest, operations } satisfies CoreExtension;
