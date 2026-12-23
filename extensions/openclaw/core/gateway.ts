import * as Option from "effect/Option";
import * as S from "effect/Schema";
import { readableItems } from "@otter/shared/schema";
import {
  historySchema,
  sessionsSchema,
  optionalBoolean,
  optionalString,
  nullableString,
  strings,
} from "./rows.ts";

import type { TalkGateway } from "./openclaw-talk.ts";

import * as Effect from "effect/Effect";
import { logger, toBase64 } from "@otter/core/extension-kit";
import type { OpenClawSettings } from "./settings.ts";
import * as Data from "effect/Data";

import {
  ProviderRefused,
  isProviderFailure,
  ProviderRateLimited,
  ProviderNotFound,
  ProviderSignedOut,
  ProviderTimedOut,
  ProviderOffline,
  OperationFailed,
  type ProviderFailure,
} from "@otter/contracts/failures";

export function gatewayRefusal(
  error: {
    message: string;
    code?: string;
    retryable?: boolean;
    retryAfterMs?: number;
    details?: unknown;
  },
  now: number,
): ProviderFailure {
  const code = gatewayCode(error) || error.code;
  const fields = { code, message: error.message };
  switch (code) {
    case "UNAUTHORIZED":
    case "AUTH_BOOTSTRAP_TOKEN_INVALID":
    case "AUTH_DEVICE_TOKEN_MISMATCH":
    case "AUTH_DEVICE_TOKEN_STALE":
    case "AUTH_PASSWORD_MISMATCH":
    case "AUTH_PASSWORD_MISSING":
    case "AUTH_TOKEN_INVALID":
    case "AUTH_TOKEN_MISSING":
    case "AUTH_TOKEN_MISMATCH":
      return new ProviderSignedOut(fields);
    case "AUTH_RATE_LIMITED":
    case "RATE_LIMITED": {
      const ms = error.retryAfterMs;
      return new ProviderRateLimited({
        ...fields,
        retryAt: ms !== undefined && Number.isFinite(ms) ? now + Math.max(0, ms) : null,
      });
    }
    case "CRON_JOB_NOT_FOUND":
    case "NOT_FOUND":
      return new ProviderNotFound(fields);
    default: {
      const failure = new ProviderRefused({ ...fields, retryable: error.retryable });
      failure.cause = error;
      return failure;
    }
  }
}

class NotOwner extends Data.TaggedError("NotOwner") {}
export class NotConfigured extends Data.TaggedError("NotConfigured") {
  override get message() {
    return "not_configured";
  }
}
export type GatewayFailure = OperationFailed | ProviderFailure;
export type ConnectionFailure = GatewayFailure | NotConfigured;

export type Request = (
  method: string,
  params: unknown,
  options?: { timeoutMs?: number | null },
) => Effect.Effect<unknown, GatewayFailure>;
export function read<A>(schema: S.ConstraintDecoder<A>) {
  const decode = S.decodeUnknownEffect(schema);
  return Effect.flatMap((value: unknown) =>
    decode(value).pipe(
      Effect.mapError(() => new OperationFailed({ message: "Invalid gateway response." })),
    ),
  );
}
export const readChatHistory = read(historySchema);
export const readSessions = read(sessionsSchema);
export const gatewayAgentSchema = S.Struct({
  id: S.String,
  name: optionalString,
  identity: S.optional(
    S.Struct({
      name: optionalString,
      emoji: optionalString,
      avatarUrl: optionalString,
    }),
  ).pipe(S.catchDecoding(() => Effect.succeed(Option.some(undefined)))),
});
export type GatewayAgent = typeof gatewayAgentSchema.Type;

export const CONNECT_TIMEOUT_MS = 8_000;

/** What a request waits for unless it says otherwise; without one, a request on a dead socket waits forever. */
export const REQUEST_TIMEOUT_MS = 30_000;

export const FILE_TIMEOUT_MS = 120_000;

/**
 * What this device asks for: what OpenClaw's own apps hold. The gateway counts
 * a chat's turns as the owner's (its `nodes` tool, its own settings) only from a
 * device with `operator.admin`. A device paired with fewer signs in with the
 * scopes it has, and asks for the rest separately (`allowOpenClawFullAccess`),
 * as the gateway refuses a paired device that just asks for more.
 */
export const SCOPES = [
  "operator.read",
  "operator.write",
  "operator.approvals",
  "operator.questions",
  "operator.admin",
  "operator.pairing",
];

export const base64url = (bytes: Uint8Array) =>
  toBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export type Gateway = {
  url: string;
  client: { request: Request };
  scopes: string[];
  /** What the gateway says it answers, its plugins' methods included. */
  methods: string[];
  capabilities: string[];
  woke: () => void;
};

/** The Otter plugin's: Otter's tools, lent to the gateway's agents while this device is there. */
export const TOOLS_NEXT = "otter.tools.next";

export const TOOLS_POLL_MS = 25_000;

/** The Otter plugin's: a message sent as the channel's owner (`extensions/openclaw/gateway`). */
export const OTTER_SEND = "otter.chat.send";

/** Who the Otter plugin sends as, which `commands.ownerAllowFrom` lists to make it the owner. */
export const OTTER_OWNER = "otter:owner";

export const holdsAll = (scopes: string[]) => SCOPES.every((scope) => scopes.includes(scope));

const failureDetails = S.Struct({
  details: S.optional(S.Struct({ code: S.optional(S.String), requestId: optionalString })),
});

export const decodeFailureDetails = S.decodeUnknownOption(failureDetails);

export function gatewayCode(error: unknown): string {
  return (
    Option.getOrUndefined(decodeFailureDetails(error))?.details?.code ??
    (isProviderFailure(error) ? error.code : "") ??
    ""
  );
}

export type Credentials = { token: string; bootstrapToken: string };

const hooks = S.Struct({ allowConversationAccess: optionalBoolean });
const entries = S.Struct({
  otter: S.optional(S.NullOr(S.Struct({ hooks: S.optional(S.NullOr(hooks)) }))),
});
const ownerSettings = S.Struct({
  hash: S.String,
  sourceConfig: S.optional(
    S.NullOr(
      S.Struct({
        commands: S.optional(S.NullOr(S.Struct({ ownerAllowFrom: S.optional(S.Unknown) }))),
        plugins: S.optional(S.NullOr(S.Struct({ entries: S.optional(S.NullOr(entries)) }))).pipe(
          S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
        ),
      }),
    ),
  ),
});

type OwnerConfig = { listed: boolean; owners: unknown[]; hash: string };

const readOwnerSettings = read(ownerSettings);

/**
 * Whether Otter is the gateway's owner (`otter:owner` in `commands.ownerAllowFrom`), and its plugin
 * may brief the agent on Otter's delivery targets (a prompt hook, which OpenClaw runs for a
 * plugin it didn't bundle only once `hooks.allowConversationAccess` says so).
 */
export const ownerConfig = Effect.fnUntraced(function* (
  g: Gateway,
): Effect.fn.Return<OwnerConfig, GatewayFailure> {
  const { sourceConfig, hash } = yield* g.client.request("config.get", {}).pipe(readOwnerSettings);
  const owners = sourceConfig?.commands?.ownerAllowFrom;
  const list = Array.isArray(owners) ? owners : [];
  const briefed = sourceConfig?.plugins?.entries?.otter?.hooks?.allowConversationAccess === true;
  return {
    listed: briefed && list.some((entry) => String(entry).trim() === OTTER_OWNER),
    owners: list,
    hash,
  };
});

/** The gateway's agent a new chat starts on: the one chosen while it's on, else the default, else the first on. */
export const startingAgent = Effect.fnUntraced(function* (
  g: Gateway,
  settings: OpenClawSettings,
): Effect.fn.Return<string, GatewayFailure> {
  const off = new Set(settings.disabledAgents);
  if (settings.model && !off.has(settings.model)) return settings.model;
  const { defaultId, agents } = yield* listAgents(g);
  return [defaultId, ...agents.map((a) => a.id)].find((id) => !off.has(id)) ?? defaultId;
});

const readAgentList = read(
  S.Struct({
    defaultId: optionalString,
    agents: S.optional(readableItems(gatewayAgentSchema)).pipe(
      S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
    ),
  }),
);

export const listAgents = Effect.fnUntraced(function* (
  g: Gateway,
): Effect.fn.Return<
  { defaultId: string; agents: GatewayAgent[] },
  OperationFailed | ProviderFailure
> {
  const result = yield* g.client.request("agents.list", {}).pipe(readAgentList);
  return { defaultId: result.defaultId ?? "main", agents: result.agents ?? [] };
});

/** The gateway's profile for connections it can't tie to a person (every token or device-token client). */
const OWNER_PROFILE_ID = "gateway-owner";

const readProfile = read(
  S.Struct({
    profile: S.Struct({
      id: S.String,
      displayName: nullableString,
      emails: strings,
    }),
  }),
);

/**
 * Who the gateway takes this device for: a person's profile, or the shared
 * profile. Not whether its turns are the owner's: that's `operator.admin`.
 * Null when the gateway can't say (an older one).
 */
export const whoAmI = Effect.fnUntraced(function* (
  g: Gateway,
): Effect.fn.Return<{ label: string } | null> {
  const answer = yield* Effect.result(g.client.request("users.self", {}).pipe(readProfile));
  if (answer._tag === "Failure") {
    logger.info("agent", "openclaw users.self failed");
    return null;
  }
  const { profile } = answer.success;
  if (profile.id === OWNER_PROFILE_ID)
    return {
      label: profile.displayName
        ? `the gateway's shared profile (${profile.displayName})`
        : "the gateway's shared profile",
    };
  return { label: profile.displayName ?? profile.emails[0] ?? profile.id };
});

export function connectError(error: ConnectionFailure): string {
  if (error._tag === "NotConfigured") return "not_configured";
  if (error._tag === "ProviderSignedOut") return "unauthorized";
  const code = gatewayCode(error);
  if (code === "PAIRING_REQUIRED") return "pairing_required";
  if (code === "CONTROL_UI_ORIGIN_NOT_ALLOWED") return "origin_not_allowed";
  return "unreachable";
}

export function connectionProblem(error: ConnectionFailure) {
  const message = CONNECT_PROBLEMS[connectError(error)] ?? CONNECT_PROBLEMS.unreachable;
  switch (error._tag) {
    case "NotConfigured":
    case "OperationFailed":
      return new OperationFailed({ message });
    case "ProviderRefused":
      return new ProviderRefused({ ...error, message });
    case "ProviderSignedOut":
      return new ProviderSignedOut({ ...error, message });
    case "ProviderRateLimited":
      return new ProviderRateLimited({ ...error, message });
    case "ProviderNotFound":
      return new ProviderNotFound({ ...error, message });
    case "ProviderOffline":
      return new ProviderOffline({ ...error, message });
    case "ProviderTimedOut":
      return new ProviderTimedOut({ ...error, message });
  }
}

export function pluginOutdated(error: GatewayFailure): GatewayFailure {
  return /unknown method/i.test(String(error))
    ? new ProviderRefused({
        message:
          "To take control, update the Otter plugin on the OpenClaw gateway: openclaw plugins update @otterware/openclaw-otter",
      })
    : error;
}

const accepted = S.Struct({ runId: optionalString });

const readAccepted = read(accepted);

/**
 * Sends through the Otter channel when the gateway has it and lists it as an owner, so the run
 * is a channel owner's; else `chat.send`. Neither run may change an automation another chat
 * made: OpenClaw allows that only to channels it ships or installs from its catalog
 * (`update_scheduled_task` does it instead). The plugin refuses (`otter_not_owner`) before
 * anything runs, so falling back never sends twice. A steer goes the same way as its turn: the
 * gateway refuses to steer a run with another sender's authority, and queues it as a turn of
 * its own, without the owner's.
 */
export const sendAsOwner = Effect.fnUntraced(function* (
  g: Gateway,
  send: {
    sessionKey: string;
    message: string;
    idempotencyKey: string;
    attachments?: unknown[];
    queueMode?: "steer";
  },
  device: string,
): Effect.fn.Return<{ runId?: string }, GatewayFailure> {
  if (g.methods.includes(OTTER_SEND) && holdsAll(g.scopes)) {
    // From this device: the run's calls to Otter's tools come here first.
    const sent = yield* g.client
      .request(
        OTTER_SEND,
        { ...send, device },
        {
          timeoutMs: FILE_TIMEOUT_MS,
        },
      )
      .pipe(
        readAccepted,
        Effect.mapError((error): OperationFailed | ProviderFailure | NotOwner =>
          /otter_not_owner/.test(error.message) ? new NotOwner() : error,
        ),
        Effect.catchTag("NotOwner", () => Effect.succeed(null)),
      );
    if (sent) return sent;
  }
  return yield* g.client
    .request("chat.send", send, { timeoutMs: FILE_TIMEOUT_MS })
    .pipe(readAccepted);
});

export const CONNECT_PROBLEMS: Record<string, string> = {
  not_configured: "Connect your gateway in Settings → Agents.",
  pairing_required: "Approve this device on your gateway, in Settings → Agents.",
  origin_not_allowed: "Your gateway doesn't accept Otter yet: see Settings → Agents.",
  unauthorized: "Your gateway didn't accept Otter's token: reconnect in Settings → Agents.",
  unreachable: "Can't reach your gateway.",
};

export const talkGateway = (g: Gateway): TalkGateway => ({
  connection: g.client,
  request: g.client.request,
  detaches: g.capabilities.includes("talk-session-close-disposition"),
});
