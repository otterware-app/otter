import * as S from "effect/Schema";
import { Rpc, RpcGroup } from "effect/rpc";
import { array } from "./schema.ts";
import { RequestFailure } from "../failures.ts";
import { mailAccount } from "./mail.ts";

export const otterAccountState = S.Struct({
  accountDataId: S.optional(S.String),
  user: S.NullOr(
    S.Struct({
      id: S.String,
      email: S.String,
      name: S.NullOr(S.String),
      picture: S.NullOr(S.String),
    }),
  ),
  realtime: S.Literals(["off", "connecting", "live"]),
  flags: S.optional(S.Record(S.String, S.Union([S.String, S.Boolean]))),
  entitlements: S.optional(array(S.String)),
});
export const signInRedirect = S.Struct({ redirectTo: S.String });
const otterDevice = S.Struct({
  token: S.String,
  name: S.String,
  current: S.Boolean,
  lastActiveAt: S.Finite,
});
const notificationConnection = S.Struct({
  email: S.String,
  provider: S.Literals(["gmail", "imap", "outlook"]),
  status: S.Literals(["ready", "connecting", "reauthorize", "retry"]),
  updatedAt: S.Finite,
});
const putPushDeviceRequest = S.Struct({
  token: S.String,
  topic: S.String,
  environment: S.Literals(["sandbox", "production"]),
  mode: S.Literals(["off", "inbox", "all"]),
  mailboxes: array(S.String),
});
const connectionProviderInfo = S.Struct({
  id: S.String,
  title: S.String,
  source: S.Literals(["account", "extension", "agent", "catalog"]),
  resources: array(S.String),
  actions: array(S.Literals(["reauthorize", "connect", "disconnect"])),
});
const accessNeed = S.Struct({
  operation: S.Literals(["listCalendars", "saveSignature"]),
  consequence: S.String,
  allow: S.String,
});
const connectionRef = S.Struct({ provider: S.String, id: S.String, owner: S.NullOr(S.String) });
const resourceKind = S.Literals(["mail", "calendar"]);

export const Account = RpcGroup.make(
  Rpc.make("otter:getState", { success: otterAccountState, error: RequestFailure }),
  Rpc.make("otter:signIn", {
    payload: S.UndefinedOr(S.Struct({ callbackURL: S.optional(S.String) })),
    success: S.NullOr(S.Union([otterAccountState, signInRedirect])),
    error: RequestFailure,
  }),
  Rpc.make("otter:cancelSignIn", { error: RequestFailure }),
  Rpc.make("otter:signOut", { success: otterAccountState, error: RequestFailure }),
  Rpc.make("otter:listDevices", { success: array(otterDevice), error: RequestFailure }),
  Rpc.make("otter:signOutDevice", {
    payload: S.Struct({ token: S.String }),
    error: RequestFailure,
  }),
  Rpc.make("otter:deleteAccount", { success: otterAccountState, error: RequestFailure }),
  Rpc.make("otter:notificationConnections", {
    success: S.Struct({
      connections: array(notificationConnection),
      providers: S.Record(S.String, S.Boolean),
    }),
    error: RequestFailure,
  }),
  Rpc.make("otter:connectNotifications", {
    payload: S.Struct({ accountId: S.String }),
    success: S.Union([S.Struct({ url: S.String }), S.Struct({ connected: S.Literal(true) })]),
    error: RequestFailure,
  }),
  Rpc.make("otter:disconnectNotifications", {
    payload: S.Struct({ accountId: S.String }),
    error: RequestFailure,
  }),
  Rpc.make("otter:setMailPushDevice", {
    payload: S.Struct({ userId: S.String, device: S.NullOr(putPushDeviceRequest) }),
    error: RequestFailure,
  }),
  Rpc.make("otter:setAgentPushDevice", {
    payload: S.Struct({
      userId: S.String,
      device: S.NullOr(
        S.Struct({
          token: S.String,
          topic: S.String,
          environment: S.Literals(["sandbox", "production"]),
        }),
      ),
    }),
    error: RequestFailure,
  }),
);
const connection = S.Struct({
  id: S.String,
  provider: S.String,
  title: S.String,
  label: S.String,
  signedIn: S.Boolean,
  source: S.Literals(["account", "extension", "agent", "catalog"]),
  resources: array(
    S.Struct({
      kind: S.String,
      granted: S.Boolean,
      enabled: S.Boolean,
      needs: array(accessNeed),
    }),
  ),
});
export const Connections = RpcGroup.make(
  Rpc.make("connections:accounts", { success: array(mailAccount), error: RequestFailure }),
  Rpc.make("connections:providers", {
    success: array(connectionProviderInfo),
    error: RequestFailure,
  }),
  Rpc.make("connections:cancelSignIn", {
    payload: S.Struct({ owner: S.NullOr(S.String) }),
    error: RequestFailure,
  }),
  Rpc.make("connections:list", {
    payload: S.UndefinedOr(S.Struct({ owner: S.NullOr(S.String) })),
    success: array(connection),
    error: RequestFailure,
  }),
  Rpc.make("connections:check", {
    payload: connectionRef,
    success: S.NullOr(connection),
    error: RequestFailure,
  }),
  Rpc.make("connections:connect", {
    payload: S.Struct({
      owner: S.NullOr(S.String),
      provider: S.String,
      sharedMail: S.optional(S.Literals(["address", "directory"])),
      email: S.optional(S.String),
      services: S.optional(array(resourceKind)),
    }),
    success: S.NullOr(connection),
    error: RequestFailure,
  }),
  Rpc.make("connections:reauthorize", {
    payload: S.Struct({
      provider: S.String,
      id: S.String,
      owner: S.NullOr(S.String),
      services: S.optional(array(resourceKind)),
      sharedMail: S.optional(S.Literals(["address", "directory"])),
    }),
    success: S.NullOr(connection),
    error: RequestFailure,
  }),
  Rpc.make("connections:disconnect", { payload: connectionRef, error: RequestFailure }),
);
