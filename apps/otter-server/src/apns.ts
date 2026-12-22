import { transportFailure } from "./delivery.ts";
import * as Option from "effect/Option";
import * as S from "effect/Schema";

import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import * as Sentry from "@sentry/cloudflare";
import { importPKCS8, SignJWT } from "jose";
import type {
  AgentClearPushMetadata,
  AgentPointer,
  AgentPushMetadata,
  MailClearPushMetadata,
  MailPushMetadata,
  NewMailPushMetadata,
} from "@otter/contracts/relay";
import type { Env } from "./env.ts";
import { log } from "./log.ts";
import type { PushDevice } from "./push.ts";

let cached: { key: string; token: string; issuedAt: number } | undefined;

/** Cached for 50 minutes: APNs rejects overly frequent provider-token rotation. */
const authorization = Effect.fnUntraced(function* (env: Env) {
  const key = `${env.APNS_KEY_ID}:${env.APNS_TEAM_ID}:${env.APNS_PRIVATE_KEY}`;
  const now = Math.floor(Date.now() / 1000);
  const current = () =>
    cached?.key === key && now - cached.issuedAt < 3000 ? cached.token : undefined;
  const existing = current();
  if (existing) return existing;
  const privateKey = yield* attempt(() => importPKCS8(env.APNS_PRIVATE_KEY!, "ES256"));
  const token = yield* attempt(() =>
    new SignJWT({})
      .setProtectedHeader({ alg: "ES256", kid: env.APNS_KEY_ID! })
      .setIssuer(env.APNS_TEAM_ID!)
      .setIssuedAt(now)
      .sign(privateKey),
  );
  // Concurrent requests may sign independently, but must send the same completed token.
  const signed = current();
  if (signed) return signed;
  cached = { key, token, issuedAt: now };
  return token;
});

export function configured(env: Env): boolean {
  return Boolean(env.APNS_KEY_ID && env.APNS_TEAM_ID && env.APNS_PRIVATE_KEY);
}

/** Explicit allowlist: never spread a Pub/Sub event or registration into the APNs body. */
export function payload(metadata: MailPushMetadata | NewMailPushMetadata) {
  return {
    aps: {
      alert: {
        title: "Otter Mail",
        body:
          metadata.version === 2
            ? "New mail. Open Otter Mail to read it."
            : "Mailbox updated. Open Otter Mail to check your mail.",
      },
      "mutable-content": 1,
      ...(metadata.version === 2 ? { sound: "default" } : {}),
    },
    otter: {
      version: metadata.version,
      userId: metadata.userId,
      email: metadata.email,
      historyId: metadata.historyId,
      mode: metadata.mode,
      ...(metadata.version === 2
        ? {
            provider: metadata.provider,
            messageId: metadata.messageId,
            ...(metadata.folder ? { folder: metadata.folder } : {}),
            ...(metadata.uidValidity ? { uidValidity: metadata.uidValidity } : {}),
          }
        : {}),
    },
  };
}

export type Result = "sent" | "invalid" | "retry" | "rejected" | { retryAfterMs: number };

/** Fetch uses the Workers outbound HTTPS transport; live APNs HTTP/2 delivery must be verified when configuring keys. */
export function send(
  env: Env,
  device: PushDevice,
  metadata: MailPushMetadata | NewMailPushMetadata,
  transport: typeof fetch = fetch,
): Effect.Effect<Result, Error> {
  return post(env, device, `${metadata.userId}:${metadata.email}`, payload(metadata), transport);
}

const AGENT_STATUS = {
  approval: "Needs approval",
  question: "Asks a question",
  message: "New message",
  finished: "Finished",
};

/** As the computer's: where it's from (the agent and its chat), then what happened; never what was said. */
export function agentPayload(userId: string, pointer: AgentPointer) {
  // The chat's title and the agent's name show twice (the alert, and the extension's copy): they're
  // cut, the title first, until the push fits APNs' limit.
  const fitted = { ...pointer };
  for (const field of ["title", "agentName"] as const) {
    let chars = Array.from(fitted[field] ?? "");
    while (chars.length > 0 && bytes(agentAlert(userId, fitted)) > APNS_MAX_BYTES) {
      chars = chars.slice(0, Math.floor(chars.length * 0.8));
      fitted[field] = chars.length > 0 ? chars.join("") : undefined;
    }
  }
  return agentAlert(userId, fitted);
}

const APNS_MAX_BYTES = 4096;
const bytes = (payload: unknown) => new TextEncoder().encode(JSON.stringify(payload)).length;

function agentAlert(userId: string, pointer: AgentPointer) {
  const title = [pointer.agentName, pointer.title].filter(Boolean).join(" · ") || "Otter Agents";
  const body = AGENT_STATUS[pointer.kind];
  const passive = pointer.kind === "finished";
  return {
    aps: {
      alert: { title, body },
      "interruption-level": passive ? "passive" : "active",
      ...(passive ? {} : { sound: "default" }),
      ...(pointer.sessionKey ? { "thread-id": pointer.sessionKey } : {}),
      // Otter Agents' extension makes it a message from the agent, with its picture.
      "mutable-content": 1,
    },
    otter: {
      version: 1,
      kind: "agent",
      userId,
      pointer: {
        kind: pointer.kind,
        agentId: pointer.agentId,
        sessionKey: pointer.sessionKey,
        ...(pointer.approvalId ? { approvalId: pointer.approvalId } : {}),
        ...(pointer.approvalKind ? { approvalKind: pointer.approvalKind } : {}),
        ...(pointer.questionId ? { questionId: pointer.questionId } : {}),
        ...(pointer.title ? { title: pointer.title } : {}),
        ...(pointer.agentName ? { agentName: pointer.agentName } : {}),
        at: pointer.at,
      },
    } satisfies AgentPushMetadata,
  };
}

/** One alert per chat: a newer update in the same chat replaces the previous one rather than stacking. */
export function sendAgent(
  env: Env,
  device: PushDevice,
  userId: string,
  pointer: AgentPointer,
  transport: typeof fetch = fetch,
): Effect.Effect<Result, Error> {
  const collapse = `${userId}:${pointer.sessionKey ?? pointer.agentId}`;
  const priority = pointer.kind === "finished" ? "5" : "10";
  return post(env, device, collapse, agentPayload(userId, pointer), transport, priority);
}

/** Silent (a background push): the iPhone removes the chat's alerts, read or answered elsewhere. */
export function clearAgent(
  env: Env,
  device: PushDevice,
  userId: string,
  sessionKey: string,
  transport: typeof fetch = fetch,
): Effect.Effect<Result, Error> {
  const body = {
    aps: { "content-available": 1 },
    otter: { version: 1, kind: "agent-clear", userId, sessionKey } satisfies AgentClearPushMetadata,
  };
  return post(env, device, `${userId}:${sessionKey}:clear`, body, transport, "5", "background");
}

/**
 * Silent: the iPhone removes these messages' alerts. Kept by APNs for a day, as an iPhone that's
 * asleep or offline would otherwise never hear it; each names every recent one, as APNs keeps
 * only the last.
 */
export function clearMail(
  env: Env,
  device: PushDevice,
  userId: string,
  email: string,
  messageIds: string[],
  transport: typeof fetch = fetch,
): Effect.Effect<Result, Error> {
  const body = (ids: string[]) => ({
    aps: { "content-available": 1 },
    otter: {
      version: 2,
      kind: "mail-clear",
      userId,
      email,
      messageIds: ids,
    } satisfies MailClearPushMetadata,
  });
  let ids = messageIds;
  while (ids.length > 1 && bytes(body(ids)) > APNS_MAX_BYTES) ids = ids.slice(0, -1);
  const expiration = String(Math.floor(Date.now() / 1000) + 86_400);
  return post(
    env,
    device,
    `${userId}:${email}:mail-clear`,
    body(ids),
    transport,
    "5",
    "background",
    expiration,
  );
}

const post = Effect.fnUntraced(function* (
  env: Env,
  device: PushDevice,
  collapseKey: string,
  body: unknown,
  transport: typeof fetch,
  priority: "5" | "10" = "10",
  type: "alert" | "background" = "alert",
  expiration = "0", // Don't queue stale alerts across sign-out/offline periods.
): Effect.fn.Return<Result, Error> {
  const host =
    device.environment === "sandbox" ? "api.sandbox.push.apple.com" : "api.push.apple.com";
  const origin = env.APNS_TEST_ORIGIN ?? `https://${host}`;
  const digest = yield* attempt(() =>
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(collapseKey)),
  );
  const collapse = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
  const fields = {
    userId: device.user_id,
    topic: device.topic,
    environment: device.environment,
    type,
  };
  // Errors and retries are handled by the durable alarm, never logged with tokens/payloads.
  const send = Effect.gen(function* () {
    const token = yield* authorization(env);
    return yield* attempt((signal) =>
      transport(`${origin}/3/device/${device.token}`, {
        method: "POST",
        redirect: "manual",
        headers: {
          authorization: `bearer ${token}`,
          "apns-topic": device.topic,
          "apns-push-type": type,
          "apns-priority": priority,
          "apns-expiration": expiration,
          "apns-collapse-id": collapse,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
        signal,
      }),
    ).pipe(Effect.timeout(8000));
  });
  const response = yield* send.pipe(
    Effect.mapError(transportFailure),
    Effect.catchTag(
      "TimeoutError",
      () => failedRequest(),
      (error) => failedRequest(error),
    ),
  );
  function failedRequest(error?: Error) {
    log("apns.failed", { ...fields, result: "retry", reason: error ? "error" : "timeout" }, "warn");
    if (error) Sentry.captureException(error, { tags: { provider: "apns" } });
    return Effect.succeed(null);
  }
  if (!response) return "retry";
  if (response.status === 200) {
    log("apns.sent", fields);
    return "sent";
  }
  const value = yield* attempt(() => response.json()).pipe(Effect.orElseSucceed(() => null));

  const error = Option.getOrNull(readFailure(value));
  const result = outcome(response.status, error, device);
  const failed = { ...fields, status: response.status, reason: error?.reason, result };
  log("apns.failed", failed, "warn");
  if ((result === "rejected" && response.status !== 410) || response.status >= 500)
    Sentry.captureException(new Error(`APNs answered ${response.status} ${error?.reason ?? ""}`), {
      tags: { provider: "apns", status: String(response.status), reason: error?.reason ?? "none" },
      user: { id: device.user_id },
    });
  return result;
});

/** What a refusal means: "invalid" (the token is gone, as when the app is deleted) is expected. */
function outcome(
  status: number,
  error: { reason?: string; timestamp?: number } | null,
  device: PushDevice,
): Result {
  if (status === 410)
    return error?.timestamp && error.timestamp < device.updated_at ? "rejected" : "invalid";
  if (error?.reason === "BadDeviceToken" || error?.reason === "DeviceTokenNotForTopic")
    return "invalid";
  if (error?.reason === "ExpiredProviderToken") {
    cached = undefined;
    return "retry";
  }
  if (status >= 500) return { retryAfterMs: 15 * 60_000 };
  if (error?.reason === "TooManyProviderTokenUpdates") return { retryAfterMs: 20 * 60_000 };
  if (status === 429) return "retry";
  return "rejected";
}

export function newer(historyId: string, previous?: string): boolean {
  return /^\d{1,20}$/.test(historyId) && (!previous || BigInt(historyId) > BigInt(previous));
}

const readFailure = S.decodeUnknownOption(
  S.Struct({
    reason: S.optional(S.String).pipe(
      S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
    ),
    timestamp: S.optional(S.Finite).pipe(
      S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
    ),
  }),
);
