import { readableRows, historySchema, rowSchema } from "./rows.ts";
import { read, pluginOutdated, type Gateway } from "./gateway.ts";
import { z } from "zod";
import * as Effect from "effect/Effect";
import { evaluate, type BrowserView } from "@otter/core/extension-kit";
import {
  type SessionForkMetadata,
  extractForkMetadata,
  isForkMetadata,
  ownSessionRows,
  forkParentKeyOf,
} from "./forks.ts";
import {
  type SessionBrowserTarget,
  sessionBrowserTargetOf,
  NODE_BROWSER_UNSUPPORTED,
  isScreencastUnsupported,
  screencastUnsupportedMessage,
} from "./browser-target.ts";
import type { Session, Methods } from "./session.ts";

type Row = Record<string, unknown>;
type HostTarget = Extract<SessionBrowserTarget, { kind: "host" }>;

const HISTORY_LIMIT = 200;
const TAB_GONE = /not running|not found|no such|closed/i;

const readHistory = (g: Gateway, sessionKey: string) =>
  g.client
    .request("chat.history", {
      sessionKey,
      limit: HISTORY_LIMIT,
    })
    .pipe(read(historySchema));

const describeSession = Effect.fnUntraced(function* (
  g: Gateway,
  key: string,
): Effect.fn.Return<Row | undefined, Error> {
  const described = yield* g.client
    .request("sessions.describe", { key })
    .pipe(read(z.object({ session: z.union([rowSchema, z.null()]).optional().catch(undefined) })))
    .pipe(Effect.catch(() => Effect.succeed(undefined)));
  const session = described?.session;
  return session && typeof session === "object" && !Array.isArray(session) ? session : undefined;
});

const readParentRows = Effect.fnUntraced(function* (
  g: Gateway,
  meta: SessionForkMetadata,
): Effect.fn.Return<Row[] | undefined, Error> {
  const parentKey = forkParentKeyOf(meta);
  if (!parentKey) return undefined;
  return yield* readHistory(g, parentKey)
    .pipe(Effect.map(({ messages }) => messages ?? []))
    .pipe(Effect.catch(() => Effect.succeed(undefined)));
});

const ownBrowserTarget = Effect.fnUntraced(function* (
  g: Gateway,
  sessionId: string,
): Effect.fn.Return<SessionBrowserTarget, Error> {
  const { messages, sessionInfo } = yield* readHistory(g, sessionId);
  const rows = messages ?? [];
  const listed = extractForkMetadata(sessionInfo);
  const target = sessionBrowserTargetOf(ownSessionRows(rows, listed));
  if (target.kind !== "host" && !isForkMetadata(listed)) return target;

  const described = yield* describeSession(g, sessionId);
  const isLineageListed = isForkMetadata(listed) || sessionInfo?.forkedFromParent === false;
  if (!isLineageListed && !described) return { kind: "pending" };
  const lineage = extractForkMetadata(sessionInfo, described);
  if (!isForkMetadata(lineage)) return target;
  return sessionBrowserTargetOf(ownSessionRows(rows, lineage, yield* readParentRows(g, lineage)));
});

const hostTabView = Effect.fnUntraced(function* (
  g: Gateway,
  gatewayUrl: string,
  { targetId, profile, url }: HostTarget,
  size: { width: number; height: number },
): Effect.fn.Return<BrowserView | null, Error> {
  const answer = yield* Effect.result(
    g.client
      .request("browser.request", {
        method: "POST",
        path: "/screencast",
        target: "host",
        ...(profile ? { query: { profile } } : {}),
        body: { targetId, maxWidth: size.width, maxHeight: size.height, quality: 70 },
      })
      .pipe(
        read(
          z
            .object({
              wsPath: z.string(),
              targetId: z.string().optional().catch(undefined),
              url: z.string().optional().catch(undefined),
            })
            .nullish(),
        ),
      ),
  );
  if (answer._tag === "Failure") {
    const error = answer.failure;
    if (isScreencastUnsupported(error))
      return { url: null, page: url, profile, unsupported: screencastUnsupportedMessage(error) };
    if (TAB_GONE.test(String(error))) return null;
    return yield* Effect.fail(error);
  }
  const view = answer.success;
  if (!view) return null;
  return {
    targetId: view.targetId ?? targetId,
    url: yield* evaluate(
      () => new URL(view.wsPath.replace(/^\//, ""), `${gatewayUrl.replace(/\/$/, "")}/`).href,
    ),
    page: view.url ?? url,
    profile,
  };
});
const browserEvents = z.object({
  run: z.string(),
  seq: z.number(),
  dialog: z
    .object({ dialogType: z.string(), message: z.string(), defaultPrompt: z.string() })
    .nullable()
    .catch(null),
  field: z.boolean().optional().catch(undefined),
  events: readableRows(z.looseObject({ type: z.string(), seq: z.number() })).catch([]),
});
export function browserMethods(
  gateway: Session["connection"]["gateway"],
): Methods<"browserView" | "browserInput" | "browserEvents" | "browserUpload"> {
  return {
    browserView(settings, sessionId, { width, height, except }) {
      return Effect.runPromise(
        Effect.gen(function* (): Effect.fn.Return<BrowserView | null, Error> {
          const g = yield* gateway(settings).pipe(
            Effect.catchTag("NotConfigured", () => Effect.succeed(null)),
          );
          if (!g) return null;
          const target = yield* ownBrowserTarget(g, sessionId);
          switch (target.kind) {
            case "none":
              return null;
            case "node":
              return { url: null, page: target.url, unsupported: NODE_BROWSER_UNSUPPORTED };
            case "pending":
              return { url: null, page: target.url, pending: true };
            case "host":
              if (target.targetId === except) return { targetId: except, url: null };
              return yield* hostTabView(g, settings.url, target, { width, height });
          }
        }),
      );
    },

    // Through the Otter plugin on the gateway (otter.browser.*), which replays it in Chromium.
    browserInput(settings, { targetId, profile, take, seq, events }) {
      return Effect.runPromise(
        Effect.gen(function* () {
          const g = yield* gateway(settings);
          yield* g.client
            .request(
              take === undefined ? "otter.browser.input" : "otter.browser.control",
              take === undefined ? { targetId, profile, seq, events } : { targetId, profile, take },
            )
            .pipe(Effect.mapError(pluginOutdated));
        }),
      );
    },

    browserEvents(settings, { targetId, profile, since, run, waitMs }) {
      return Effect.runPromise(
        Effect.gen(function* () {
          const g = yield* gateway(settings);
          return yield* g.client
            .request(
              "otter.browser.events",
              { targetId, profile, since, run, waitMs },
              { timeoutMs: waitMs + 15_000 },
            )
            .pipe(read(browserEvents))
            .pipe(Effect.mapError(pluginOutdated));
        }),
      );
    },

    browserUpload(settings, { targetId, profile, files }) {
      return Effect.runPromise(
        Effect.gen(function* () {
          const g = yield* gateway(settings);
          yield* g.client
            .request("otter.browser.upload", { targetId, profile, files }, { timeoutMs: 60_000 })
            .pipe(Effect.mapError(pluginOutdated));
        }),
      );
    },
  };
}
