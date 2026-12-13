import type { CoreExtension } from "@otter/core/extension-kit";
import { manifest } from "../manifest.ts";
import { operations } from "./operations.ts";

export default { manifest, operations } satisfies CoreExtension;
