import * as Data from "effect/Data";
import { rowSchema, optionalBoolean, optionalString } from "./rows.ts";
import * as Option from "effect/Option";
import * as S from "effect/Schema";
import { readableItems } from "@otter/shared/schema";
import { read, readChatHistory, pluginOutdated, type Gateway } from "./gateway.ts";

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
    .pipe(readChatHistory);

const readSession = read(
  S.Struct({
    session: S.optional(S.Union([rowSchema, S.Null])).pipe(
      S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
    ),
  }),
);

const describeSession = Effect.fnUntraced(function* (
  g: Gateway,
  key: string,
): Effect.fn.Return<Row | undefined, Error> {
  const described = yield* g.client
    .request("sessions.describe", { key })
    .pipe(readSession)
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

class ScreencastUnsupported extends Data.TaggedError("ScreencastUnsupported")<{
  message: string;
}> {}
class BrowserTabGone extends Data.TaggedError("BrowserTabGone") {}

const readView = read(
  S.optional(
    S.NullOr(
      S.Struct({
        wsPath: S.String,
        targetId: optionalString,
        url: optionalString,
      }),
    ),
  ),
);

const hostTabView = Effect.fnUntraced(function* (
  g: Gateway,
  gatewayUrl: string,
  { targetId, profile, url }: HostTarget,
  size: { width: number; height: number },
): Effect.fn.Return<BrowserView | null, Error> {
  return yield* g.client
    .request("browser.request", {
      method: "POST",
      path: "/screencast",
      target: "host",
      ...(profile ? { query: { profile } } : {}),
      body: { targetId, maxWidth: size.width, maxHeight: size.height, quality: 70 },
    })
    .pipe(
      readView,
      Effect.mapError((error): Error | ScreencastUnsupported | BrowserTabGone => {
        if (isScreencastUnsupported(error))
          return new ScreencastUnsupported({ message: screencastUnsupportedMessage(error) });
        return TAB_GONE.test(String(error)) ? new BrowserTabGone() : error;
      }),
      Effect.flatMap((view) => {
        if (!view) return Effect.succeed(null);
        return evaluate(() => ({
          targetId: view.targetId ?? targetId,
          url: new URL(view.wsPath.replace(/^\//, ""), `${gatewayUrl.replace(/\/$/, "")}/`).href,
          page: view.url ?? url,
          profile,
        }));
      }),
      Effect.catchTag("BrowserTabGone", () => Effect.succeed(null)),
      Effect.catchTag("ScreencastUnsupported", (error) =>
        Effect.succeed({ url: null, page: url, profile, unsupported: error.message }),
      ),
    );
});
const browserEvents = S.Struct({
  run: S.String,
  seq: S.Finite,
  dialog: S.NullOr(
    S.Struct({ dialogType: S.String, message: S.String, defaultPrompt: S.String }),
  ).pipe(
    S.catchDecoding(() => Effect.succeed(Option.some(null))),
    S.withDecodingDefaultType(Effect.succeed(null)),
  ),
  field: optionalBoolean,
  events: readableItems(
    S.StructWithRest(S.Struct({ type: S.String, seq: S.Finite }), [rowSchema]),
  ).pipe(
    S.catchDecoding(() => Effect.succeed(Option.some([]))),
    S.withDecodingDefaultType(Effect.sync(() => [])),
  ),
});

const readBrowserEvents = read(browserEvents);

export function browserMethods(
  gateway: Session["connection"]["gateway"],
): Methods<"browserView" | "browserInput" | "browserEvents" | "browserUpload"> {
  return {
    browserView(settings, sessionId, { width, height, except }) {
      return Effect.gen(function* (): Effect.fn.Return<BrowserView | null, Error> {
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
      });
    },

    // Through the Otter plugin on the gateway (otter.browser.*), which replays it in Chromium.
    browserInput(settings, { targetId, profile, take, seq, events }) {
      return Effect.gen(function* () {
        const g = yield* gateway(settings);
        yield* g.client
          .request(
            take === undefined ? "otter.browser.input" : "otter.browser.control",
            take === undefined ? { targetId, profile, seq, events } : { targetId, profile, take },
          )
          .pipe(Effect.mapError(pluginOutdated));
      });
    },

    browserEvents(settings, { targetId, profile, since, run, waitMs }) {
      return Effect.gen(function* () {
        const g = yield* gateway(settings);
        return yield* g.client
          .request(
            "otter.browser.events",
            { targetId, profile, since, run, waitMs },
            { timeoutMs: waitMs + 15_000 },
          )
          .pipe(readBrowserEvents)
          .pipe(Effect.mapError(pluginOutdated));
      });
    },

    browserUpload(settings, { targetId, profile, files }) {
      return Effect.gen(function* () {
        const g = yield* gateway(settings);
        yield* g.client
          .request("otter.browser.upload", { targetId, profile, files }, { timeoutMs: 60_000 })
          .pipe(Effect.mapError(pluginOutdated));
      });
    },
  };
}
