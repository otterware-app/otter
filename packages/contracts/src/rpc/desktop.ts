import * as S from "effect/Schema";
import { Rpc, RpcGroup } from "effect/rpc";
import { array } from "./schema.ts";
import { LocalFailure, RequestFailure } from "../failures.ts";

const connectedAgent = S.Struct({
  access: S.Literals(["full-access", "read-only", "safe"]),
  id: S.String,
  name: S.String,
  createdAt: S.Finite,
  lastUsedAt: S.NullOr(S.Finite),
});

export const ConnectedAgents = RpcGroup.make(
  Rpc.make("mcp:listAgents", {
    success: S.Struct({ url: S.String, tokens: array(connectedAgent) }),
    error: LocalFailure,
  }),
  Rpc.make("mcp:addAgent", {
    payload: S.Struct({ name: S.String, access: S.Literals(["full-access", "read-only", "safe"]) }),
    success: S.String,
    error: LocalFailure,
  }),
  Rpc.make("mcp:setAgentAccess", {
    payload: S.Struct({ id: S.String, access: S.Literals(["full-access", "read-only", "safe"]) }),
    error: LocalFailure,
  }),
  Rpc.make("mcp:removeAgent", { payload: S.Struct({ id: S.String }), error: LocalFailure }),
);
export const Desktop = RpcGroup.make(
  Rpc.make("desktop:syncAll", {
    success: S.Struct({ ok: S.Literal(true) }),
    error: RequestFailure,
  }),
  Rpc.make("desktop:attachmentBytes", {
    payload: S.Struct({ accountId: S.String, messageId: S.String, attachmentId: S.String }),
    success: S.Uint8Array,
    error: RequestFailure,
  }),
);
