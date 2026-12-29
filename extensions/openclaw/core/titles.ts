import * as S from "effect/Schema";
import { isNonEmptyString, nonEmptyStringOf, optionalString, nullableString } from "./rows.ts";
import { read, listAgents, type Gateway } from "./gateway.ts";

import * as Effect from "effect/Effect";
import { logger } from "@otter/core/extension-kit";
import { runOf } from "./transcript.ts";

const readTitle = read(S.Struct({ title: nullableString }));

/**
 * The gateway titles only its own apps' chats (`dashboard:`, `ios-`, `node-`
 * keys) with its model; ours ask the same model.
 */
export const writeTitle = Effect.fnUntraced(function* (
  g: Gateway,
  sessionKey: string,
  message: string,
) {
  const { title } = yield* g.client
    .request(
      "sessions.title.prepare",
      {
        agentId: sessionKey.split(":")[1],
        message: message.slice(0, 1000),
      },
      { timeoutMs: 90_000 },
    )
    .pipe(readTitle);
  return title || null;
});

/** The session's label, so the gateway's screens show the title too; labels are unique there. */
export const keepTitle = Effect.fnUntraced(function* (
  g: Gateway,
  sessionKey: string,
  title: string,
): Effect.fn.Return<void, never> {
  yield* g.client
    .request("sessions.patch", { key: sessionKey, label: title })
    .pipe(Effect.catch(() => Effect.sync(() => logger.info("agent", "openclaw label failed"))));
});
export const nameSession = Effect.fnUntraced(function* (
  g: Gateway,
  sessionKey: string,
  message: string,
  named: (title: string) => void,
): Effect.fn.Return<void, never> {
  const title = yield* writeTitle(g, sessionKey, message).pipe(
    Effect.catch(() =>
      Effect.sync(() => {
        logger.info("agent", "openclaw title failed");
        return null;
      }),
    ),
  );
  if (!title) return;
  named(title);
  yield* keepTitle(g, sessionKey, title);
});

export const agentOf = (sessionKey: string) => sessionKey.split(":")[1] ?? "";

export const isOtterChat = (sessionKey: string) => sessionKey.split(":")[2] === "otter-mail";

/**
 * What the gateway calls a session. One without a name goes by its key, which says nothing to you.
 * An agent's main session holds all it was ever sent, so only a name it was given is its own.
 */
export function sessionTitle(
  row: Record<string, unknown>,
  fields = ["displayName", "label", "derivedTitle"],
): string | undefined {
  if (row.isMain === true) return nonEmptyStringOf(row.label) ?? "Main chat";
  const key = String(row.key);
  return fields
    .map((field) => row[field])
    .find((name) => isNonEmptyString(name) && !key.endsWith(name)) as string | undefined;
}

export const shortDate = (at: number) =>
  new Date(at).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });

const jobSchema = S.Union([
  S.Struct({
    name: optionalString,
    schedule: optionalString,
  }),
  S.Null,
]);
export type Job = typeof jobSchema.Type;

export const JOB_CACHE_MS = 10 * 60 * 1000;

/** An automation's schedule as the gateway keeps it, short. */
export function scheduleText(schedule: Record<string, unknown>): string | undefined {
  if (schedule.kind === "cron" && typeof schedule.expr === "string")
    return typeof schedule.tz === "string" ? `${schedule.expr} (${schedule.tz})` : schedule.expr;
  if (schedule.kind === "every" && typeof schedule.everyMs === "number") {
    const minutes = Math.round(schedule.everyMs / 60_000);
    return minutes >= 60 && minutes % 60 === 0
      ? `Every ${minutes / 60}h`
      : minutes >= 1
        ? `Every ${minutes}m`
        : `Every ${Math.round(schedule.everyMs / 1000)}s`;
  }
  if (schedule.kind === "at") return "Once";
  return undefined;
}

/** When a delivery (`delivery:<row id>`) was written; nothing for a run. */
export function deliveredAt(
  rows: Record<string, unknown>[] | undefined,
  runId: string,
): number | undefined {
  if (!runId.startsWith("delivery:")) return undefined;
  const row = rows?.find((m) => runOf(m) === runId);
  const at = Number(
    (row?.__openclaw as { recordTimestampMs?: unknown } | undefined)?.recordTimestampMs,
  );
  return Number.isFinite(at) ? at : undefined;
}

/** The gateway's agents' names (an agent's identity: Rowan), by id. */
export const agentNames = Effect.fnUntraced(function* (
  g: Gateway,
): Effect.fn.Return<Map<string, string>, never> {
  const { agents } = yield* listAgents(g).pipe(Effect.catch(() => Effect.succeed({ agents: [] })));
  return new Map(
    (agents ?? []).flatMap((a) => {
      const name = a.identity?.name ?? a.name;
      return name ? [[a.id, name] as const] : [];
    }),
  );
});
