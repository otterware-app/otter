import type { ErrorReportOperations, SupportOperations } from "@otter/contracts/support";
import { MAX_SUPPORT_BODY } from "@otter/shared/support";
import { attempt, type Operations } from "@otter/runtime/effects";
import { platform } from "@otter/runtime/platform";
import { errorReportsConfig } from "@otter/runtime/support/error-reports";
import { collectSupportDiagnostics } from "./support.ts";

export const reports: Operations<ErrorReportOperations> = {
  config: () => attempt(errorReportsConfig),
};

export const support: Operations<SupportOperations> = {
  diagnostics: () => attempt(collectSupportDiagnostics),
  saveReport: (params) =>
    attempt(() => {
      if (typeof params?.contents !== "string" || params.contents.length > MAX_SUPPORT_BODY)
        throw new Error("Invalid report.");
      const bytes = new TextEncoder().encode(params.contents);
      const filename =
        params.filename === "Otter diagnostics.json" ? params.filename : "Otter report.md";
      return platform().userFiles.save(filename, bytes);
    }),
};
