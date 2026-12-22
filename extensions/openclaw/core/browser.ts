import { type BrowserEvents, type BrowserView } from "@otter/core/extension-kit";
import { isNotConfigured, pluginOutdated, type Gateway } from "./gateway.ts";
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
  g.client.request<{ messages?: Row[]; sessionInfo?: Row }>("chat.history", {
    sessionKey,
    limit: HISTORY_LIMIT,
  });

async function describeSession(g: Gateway, key: string): Promise<Row | undefined> {
  const described = await g.client
    .request<{ session?: Row | null }>("sessions.describe", { key })
    .catch(() => undefined);
  const session = described?.session;
  return session && typeof session === "object" && !Array.isArray(session) ? session : undefined;
}

async function readParentRows(g: Gateway, meta: SessionForkMetadata): Promise<Row[] | undefined> {
  const parentKey = forkParentKeyOf(meta);
  if (!parentKey) return undefined;
  return readHistory(g, parentKey)
    .then(({ messages }) => messages ?? [])
    .catch(() => undefined);
}

async function ownBrowserTarget(g: Gateway, sessionId: string): Promise<SessionBrowserTarget> {
  const { messages, sessionInfo } = await readHistory(g, sessionId);
  const rows = messages ?? [];
  const listed = extractForkMetadata(sessionInfo);
  const target = sessionBrowserTargetOf(ownSessionRows(rows, listed));
  if (target.kind !== "host" && !isForkMetadata(listed)) return target;

  const described = await describeSession(g, sessionId);
  const isLineageListed = isForkMetadata(listed) || sessionInfo?.forkedFromParent === false;
  if (!isLineageListed && !described) return { kind: "pending" };
  const lineage = extractForkMetadata(sessionInfo, described);
  if (!isForkMetadata(lineage)) return target;
  return sessionBrowserTargetOf(ownSessionRows(rows, lineage, await readParentRows(g, lineage)));
}

async function hostTabView(
  g: Gateway,
  gatewayUrl: string,
  { targetId, profile, url }: HostTarget,
  size: { width: number; height: number },
): Promise<BrowserView | null> {
  try {
    const view = await g.client.request<{ wsPath: string; targetId?: string; url?: string }>(
      "browser.request",
      {
        method: "POST",
        path: "/screencast",
        target: "host",
        ...(profile ? { query: { profile } } : {}),
        body: { targetId, maxWidth: size.width, maxHeight: size.height, quality: 70 },
      },
    );
    if (!view) return null;
    return {
      targetId: view.targetId ?? targetId,
      url: new URL(view.wsPath.replace(/^\//, ""), `${gatewayUrl.replace(/\/$/, "")}/`).href,
      page: view.url ?? url,
      profile,
    };
  } catch (error) {
    if (isScreencastUnsupported(error))
      return { url: null, page: url, profile, unsupported: screencastUnsupportedMessage(error) };
    if (TAB_GONE.test(String(error))) return null;
    throw error;
  }
}

export function browserMethods(
  gateway: Session["connection"]["gateway"],
): Methods<"browserView" | "browserInput" | "browserEvents" | "browserUpload"> {
  return {
    async browserView(settings, sessionId, { width, height, except }) {
      const g = await gateway(settings).catch((error: unknown) => {
        if (isNotConfigured(error)) return null;
        throw error;
      });
      if (!g) return null;
      const target = await ownBrowserTarget(g, sessionId);
      switch (target.kind) {
        case "none":
          return null;
        case "node":
          return { url: null, page: target.url, unsupported: NODE_BROWSER_UNSUPPORTED };
        case "pending":
          return { url: null, page: target.url, pending: true };
        case "host":
          if (target.targetId === except) return { targetId: except, url: null };
          return hostTabView(g, settings.url, target, { width, height });
      }
    },

    // Through the Otter plugin on the gateway (otter.browser.*), which replays it in Chromium.
    async browserInput(settings, { targetId, profile, take, seq, events }) {
      const g = await gateway(settings);
      await g.client
        .request(
          take === undefined ? "otter.browser.input" : "otter.browser.control",
          take === undefined ? { targetId, profile, seq, events } : { targetId, profile, take },
        )
        .catch(pluginOutdated);
    },

    async browserEvents(settings, { targetId, profile, since, run, waitMs }) {
      const g = await gateway(settings);
      return g.client
        .request<BrowserEvents>(
          "otter.browser.events",
          { targetId, profile, since, run, waitMs },
          { timeoutMs: waitMs + 15_000 },
        )
        .catch(pluginOutdated);
    },

    async browserUpload(settings, { targetId, profile, files }) {
      const g = await gateway(settings);
      await g.client
        .request("otter.browser.upload", { targetId, profile, files }, { timeoutMs: 60_000 })
        .catch(pluginOutdated);
    },
  };
}
