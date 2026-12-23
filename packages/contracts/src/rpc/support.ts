import * as S from "effect/Schema";
import { Rpc, RpcGroup } from "effect/rpc";
import { LocalFailure } from "../failures.ts";
import { array } from "./schema.ts";
import { catalogRequest, installedExtension } from "@otterware/sdk/host";

const keybindingRule = S.Struct({ key: S.String, command: S.String });
const supportError = S.Struct({
  at: S.String,
  scope: S.String,
  category: S.Literals([
    "other",
    "authentication",
    "rate limit",
    "timeout",
    "network",
    "storage",
    "protocol",
  ]),
  httpStatus: S.NullOr(S.Finite),
  frames: array(S.String),
});
const supportDiagnostics = S.Struct({
  schemaVersion: S.Literal(1),
  generatedAt: S.String,
  version: S.String,
  platform: S.Literals(["web", "desktop", "mobile"]),
  environment: S.String,
  syncIntervalSeconds: S.NullOr(S.Finite),
  reportId: S.optional(S.NullOr(S.String)),
  mailboxes: array(
    S.Struct({
      mailbox: S.String,
      provider: S.Literals(["gmail", "imap", "outlook"]),
      enabled: S.Boolean,
      authenticated: S.Boolean,
      sync: S.NullOr(
        S.Struct({
          syncing: S.Boolean,
          phase: S.String,
          synced: S.Finite,
          total: S.NullOr(S.Finite),
          lastSyncAt: S.NullOr(S.Finite),
          fullSyncDone: S.Boolean,
          error: S.NullOr(
            S.Literals([
              "other",
              "authentication",
              "rate limit",
              "timeout",
              "network",
              "storage",
              "protocol",
            ]),
          ),
        }),
      ),
    }),
  ),
  errors: array(supportError),
  unavailable: array(S.String),
});
const reportUser = S.Struct({
  id: S.String,
  email: S.optional(S.String),
  username: S.optional(S.String),
});
export const errorReportsConfig = S.Struct({
  available: S.Boolean,
  enabled: S.Boolean,
  reportId: S.String,
  user: reportUser,
});
const catalogEntry = S.Struct({
  id: S.String,
  source: S.Literals(["directory", "private", "developer"]),
  latest: S.NullOr(installedExtension.fields.release),
  installed: S.NullOr(installedExtension),
  activation: S.optional(S.String),
  blocked: S.optional(S.String),
});
const catalogSnapshot = S.Struct({
  owner: S.String,
  revision: S.Finite,
  developerMode: S.Boolean,
  entries: array(catalogEntry),
  unavailable: S.optional(array(S.Struct({ id: S.String, count: S.Finite }))),
  warning: S.optional(S.String),
});
const catalogRecord = S.Struct({
  id: S.String,
  title: S.String,
  completed: S.Boolean,
  createdAt: S.Finite,
});
const catalogResult = S.Struct({ revision: S.Finite, records: array(catalogRecord) });

export const Preferences = RpcGroup.make(
  Rpc.make("preferences:getUi", {
    payload: S.UndefinedOr(S.Struct({ initialize: S.optional(S.Boolean) })),
    success: S.Record(S.String, S.UndefinedOr(S.String)),
    error: LocalFailure,
  }),
  Rpc.make("preferences:setUi", {
    payload: S.Struct({
      key: S.String,
      value: S.String,
      owner: S.optional(S.NullOr(S.String)),
      missing: S.optional(S.Boolean),
    }),
    error: LocalFailure,
  }),
);
export const Keybindings = RpcGroup.make(
  Rpc.make("keybindings:read", {
    payload: S.UndefinedOr(S.Struct({ owner: S.optional(S.NullOr(S.String)) })),
    success: S.Struct({ rules: S.NullOr(array(keybindingRule)) }),
    error: LocalFailure,
  }),
  Rpc.make("keybindings:write", {
    payload: S.Struct({ rules: array(keybindingRule), owner: S.optional(S.NullOr(S.String)) }),
    success: S.Struct({ rules: S.NullOr(array(keybindingRule)) }),
    error: LocalFailure,
  }),
);
export const Support = RpcGroup.make(
  Rpc.make("support:diagnostics", { success: supportDiagnostics, error: LocalFailure }),
  Rpc.make("support:saveReport", {
    payload: S.Struct({
      contents: S.String,
      filename: S.optional(S.Literal("Otter diagnostics.json")),
    }),
    success: S.Boolean,
    error: LocalFailure,
  }),
);
export const ErrorReports = RpcGroup.make(
  Rpc.make("errorReports:config", { success: errorReportsConfig, error: LocalFailure }),
);
export const Catalog = RpcGroup.make(
  Rpc.make("catalog:list", {
    payload: catalogRequest.list,
    success: catalogSnapshot,
    error: LocalFailure,
  }),
  Rpc.make("catalog:search", {
    payload: catalogRequest.search,
    success: array(S.Struct({ connectionId: S.String, record: catalogRecord })),
    error: LocalFailure,
  }),
  Rpc.make("catalog:inspect", {
    payload: catalogRequest.inspect,
    success: installedExtension.fields.release,
    error: LocalFailure,
  }),
  Rpc.make("catalog:change", {
    payload: catalogRequest.change,
    success: catalogSnapshot,
    error: LocalFailure,
  }),
  Rpc.make("catalog:invoke", {
    payload: catalogRequest.invoke,
    success: catalogResult,
    error: LocalFailure,
  }),
);
