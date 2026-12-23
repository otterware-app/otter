import type { ErrorReportOperations, SupportOperations } from "@otter/contracts/support";
import { MAX_SUPPORT_BODY } from "@otter/shared/support";
import * as Effect from "effect/Effect";
import { OperationFailed } from "@otter/contracts/failures";
import type { Operations } from "@otter/runtime/effects";
import { UserFiles } from "@otter/runtime/interactions";
import { errorReportsConfig } from "@otter/runtime/support/error-reports";
import { collectSupportDiagnostics } from "./support.ts";

export const reports: Operations<ErrorReportOperations> = {
  config: () => errorReportsConfig,
};

export const support: Operations<SupportOperations> = {
  diagnostics: () => collectSupportDiagnostics,
  saveReport: (params) =>
    Effect.gen(function* () {
      if (typeof params?.contents !== "string" || params.contents.length > MAX_SUPPORT_BODY)
        return yield* new OperationFailed({ message: "Invalid report." });
      const bytes = new TextEncoder().encode(params.contents);
      const filename =
        params.filename === "Otter diagnostics.json" ? params.filename : "Otter report.md";
      const files = yield* UserFiles;
      return yield* files.save(filename, bytes);
    }),
};
