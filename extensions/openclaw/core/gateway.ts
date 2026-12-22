import { readableRows } from "./rows.ts";
import type { TalkGateway } from "./openclaw-talk.ts";
import { z } from "zod";
import * as Effect from "effect/Effect";
import { logger, toBase64 } from "@otter/core/extension-kit";
import { type OpenClawSettings } from "./settings.ts";
import * as Data from "effect/Data";

const optionalString = z.string().optional().catch(undefined);

export class GatewayRefused extends Data.TaggedError("GatewayRefused")<{
  message: string;
  code?: string;
  details?: unknown;
  retryable?: boolean;
}> {}
export class NotConfigured extends Data.TaggedError("NotConfigured") {
  override get message() {
    return "not_configured";
  }
}
export type Request = (
  method: string,
  params: unknown,
  options?: { timeoutMs?: number | null },
) => Effect.Effect<unknown, Error | GatewayRefused>;
export const read = <A>(schema: z.ZodType<A>) =>
  Effect.flatMap((value: unknown) => {
    const parsed = schema.safeParse(value);
    return parsed.success
      ? Effect.succeed(parsed.data)
      : Effect.fail(new Error("Invalid gateway response."));
  });

export const gatewayAgentSchema = z.object({
  id: z.string(),
  name: optionalString,
  identity: z
    .object({
      name: optionalString,
      emoji: optionalString,
      avatarUrl: optionalString,
    })
    .optional()
    .catch(undefined),
});
export type GatewayAgent = z.infer<typeof gatewayAgentSchema>;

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

export const failureDetails = z.object({
  details: z.object({ code: z.string().optional(), requestId: optionalString }).optional(),
});
export function gatewayCode(error: unknown): string {
  return failureDetails.safeParse(error).data?.details?.code ?? "";
}

export type Credentials = { token: string; bootstrapToken: string };

const hooks = z.object({ allowConversationAccess: z.boolean().optional().catch(undefined) });
const entries = z.object({ otter: z.object({ hooks: hooks.nullish() }).nullish() });
const ownerSettings = z.object({
  hash: z.string(),
  sourceConfig: z
    .object({
      commands: z.object({ ownerAllowFrom: z.unknown().optional() }).nullish(),
      plugins: z.object({ entries: entries.nullish() }).nullish().catch(undefined),
    })
    .nullish(),
});

type OwnerConfig = { listed: boolean; owners: unknown[]; hash: string };

/**
 * Whether Otter is the gateway's owner (`otter:owner` in `commands.ownerAllowFrom`), and its plugin
 * may brief the agent on Otter's delivery targets (a prompt hook, which OpenClaw runs for a
 * plugin it didn't bundle only once `hooks.allowConversationAccess` says so).
 */
export const ownerConfig = Effect.fnUntraced(function* (
  g: Gateway,
): Effect.fn.Return<OwnerConfig, Error> {
  const { sourceConfig, hash } = yield* g.client
    .request("config.get", {})
    .pipe(read(ownerSettings));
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
): Effect.fn.Return<string, Error> {
  const off = new Set(settings.disabledAgents);
  if (settings.model && !off.has(settings.model)) return settings.model;
  const { defaultId, agents } = yield* listAgents(g);
  return [defaultId, ...agents.map((a) => a.id)].find((id) => !off.has(id)) ?? defaultId;
});

export const listAgents = Effect.fnUntraced(function* (
  g: Gateway,
): Effect.fn.Return<{ defaultId: string; agents: GatewayAgent[] }, Error> {
  const result = yield* g.client.request("agents.list", {}).pipe(
    read(
      z.object({
        defaultId: optionalString,
        agents: readableRows(gatewayAgentSchema).optional().catch(undefined),
      }),
    ),
  );
  return { defaultId: result.defaultId ?? "main", agents: result.agents ?? [] };
});

/** The gateway's profile for connections it can't tie to a person (every token or device-token client). */
const OWNER_PROFILE_ID = "gateway-owner";

/**
 * Who the gateway takes this device for: a person's profile, or the shared
 * profile. Not whether its turns are the owner's: that's `operator.admin`.
 * Null when the gateway can't say (an older one).
 */
export const whoAmI = Effect.fnUntraced(function* (
  g: Gateway,
): Effect.fn.Return<{ label: string } | null, Error> {
  const answer = yield* Effect.result(
    g.client.request("users.self", {}).pipe(
      read(
        z.object({
          profile: z.object({
            id: z.string(),
            displayName: z.string().nullish().catch(undefined),
            emails: z.array(z.string()).catch([]),
          }),
        }),
      ),
    ),
  );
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

export function connectError(error: unknown): string {
  const code = gatewayCode(error);
  if (code === "PAIRING_REQUIRED") return "pairing_required";
  if (code === "CONTROL_UI_ORIGIN_NOT_ALLOWED") return "origin_not_allowed";
  const message = error instanceof Error ? error.message : String(error);
  if (message === "not_configured") return message;
  return /token|unauthori[sz]ed/i.test(message) ? "unauthorized" : "unreachable";
}

export function pluginOutdated(error: Error): Error {
  return /unknown method/i.test(String(error))
    ? new Error(
        "To take control, update the Otter plugin on the OpenClaw gateway: openclaw plugins update @otterware/openclaw-otter",
      )
    : error;
}

const accepted = z.object({ runId: optionalString });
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
): Effect.fn.Return<{ runId?: string }, Error | GatewayRefused> {
  if (g.methods.includes(OTTER_SEND) && holdsAll(g.scopes)) {
    // From this device: the run's calls to Otter's tools come here first.
    const sent = yield* Effect.result(
      g.client
        .request(
          OTTER_SEND,
          { ...send, device },
          {
            timeoutMs: FILE_TIMEOUT_MS,
          },
        )
        .pipe(read(accepted)),
    );
    if (sent._tag === "Success") return sent.success;
    if (!/otter_not_owner/.test(sent.failure.message)) return yield* Effect.fail(sent.failure);
  }
  return yield* g.client
    .request("chat.send", send, { timeoutMs: FILE_TIMEOUT_MS })
    .pipe(read(accepted));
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
