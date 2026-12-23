import type { Operations } from "./rpc/schema.ts";
import type { Support, ErrorReports } from "./rpc/support.ts";
export type SupportError = {
  at: string;
  scope: string;
  category:
    | "authentication"
    | "rate limit"
    | "timeout"
    | "network"
    | "storage"
    | "protocol"
    | "other";
  httpStatus: number | null;
  frames: string[];
};

export type SupportDiagnostics = {
  schemaVersion: 1;
  generatedAt: string;
  version: string;
  platform: "desktop" | "web" | "mobile";
  environment: string;
  syncIntervalSeconds: number | null;
  reportId?: string | null;
  mailboxes: {
    mailbox: string;
    provider: "gmail" | "imap" | "outlook";
    enabled: boolean;
    authenticated: boolean;
    sync: {
      syncing: boolean;
      phase: string;
      synced: number;
      total: number | null;
      lastSyncAt: number | null;
      fullSyncDone: boolean;
      error: SupportError["category"] | null;
    } | null;
  }[];
  errors: SupportError[];
  unavailable: string[];
};

export type ReportUser = { id: string; email?: string; username?: string };

export type ErrorReportsConfig = {
  available: boolean;
  enabled: boolean;
  reportId: string;
  user: ReportUser;
};

export type SupportOperations = Operations<typeof Support>;

export type ErrorReportOperations = Operations<typeof ErrorReports>;

export const SUPPORT_TYPES = { bug: "Bug report", feature: "Feature request" } as const;
export const SUPPORT_PLATFORMS = {
  mac: "Mac",
  linux: "Linux",
  web: "Web",
  ios: "iPhone",
} as const;

export type SupportAgent = { id: "claude" | "codex"; label: string };
export type SupportTerminals = {
  apps: { id: string; name: string }[];
  defaultName: string | null;
  selectedId: string | null;
};
export type SupportReport = {
  /** Optional so existing saved investigations can still be resumed. */
  kind?: keyof typeof SUPPORT_TYPES;
  platform?: keyof typeof SUPPORT_PLATFORMS;
  title: string;
  happened: string;
  expected: string;
  steps: string;
};
export type SupportDraft = { title: string; body: string; kind: "issue" | "findings" };
export type SupportSession = {
  id: string;
  agent: SupportAgent["id"];
  report: SupportReport;
  body: string;
  diagnostics: SupportDiagnostics | null;
  hasScreenshot: boolean;
};
