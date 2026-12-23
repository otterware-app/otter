import type { Input, Output } from "@otter/contracts/rpc/transport";
import type { LogLevel, ReportTags, SerializedError } from "@otter/shared/error-reports";
import type { OutlookSignInResult } from "@otter/contracts/relay";
import type { ResourceKind, SharedMailAccess } from "@otter/contracts";
import type {
  LanguageDetection,
  NotificationMatch,
  NotificationSpec,
  PickedFile,
  TranslationResult,
} from "@otter/core";

export type GoogleSignInResult = {
  email: string;
  name: string;
  picture: string | null;
  sealed: string;
  accessToken: string;
  expiresIn: number;
  granted?: ResourceKind[];
};

export { GMAIL_SIGN_IN_CANCELLED as SIGN_IN_CANCELLED } from "@otter/contracts/relay";

export type PageRequests = {
  todoistSignIn: { params: { url?: string; close?: boolean }; result: string };
  pickFiles: { params: undefined; result: PickedFile[] };
  googleSignIn: {
    params: { loginHint?: string; services?: ResourceKind[] };
    result: GoogleSignInResult;
  };
  outlookSignIn: {
    params: {
      loginHint?: string;
      services?: ResourceKind[];
      sharedMail?: SharedMailAccess;
    };
    result: OutlookSignInResult;
  };
  detectLanguage: { params: { text: string }; result: LanguageDetection };
  translate: {
    params: { texts: string[]; source: string; target: string };
    result: TranslationResult;
  };
};

export type PageEffect =
  | ({ kind: "notify" } & NotificationSpec)
  | ({ kind: "dismissNotification" } & NotificationMatch)
  | { kind: "badge"; count: number }
  | { kind: "download"; name: string; bytes: Uint8Array }
  | { kind: "open"; name: string; bytes: Uint8Array };

export type ToWorker =
  | { type: "rpc"; message: Input }
  | { type: "reply"; id: number; result?: unknown; error?: string }
  | { type: "resume" };

export type FromWorker =
  | { type: "ready" }
  | { type: "failed"; error: string }
  | { type: "rpc"; response: Output }
  | { type: "event"; channel: string; params: unknown }
  | {
      type: "request";
      origin?: number;
      id: number;
      kind: keyof PageRequests;
      params: PageRequests[keyof PageRequests]["params"];
    }
  | ({ type: "effect"; origin?: number } & PageEffect)
  | {
      type: "report";
      level: LogLevel;
      scope: string;
      message: string;
      error?: SerializedError;
      tags?: ReportTags;
    };
