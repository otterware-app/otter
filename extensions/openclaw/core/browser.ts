import { type BrowserEvents, type BrowserView } from "@otter/core/extension-kit";
import { pluginOutdated } from "./gateway.ts";
import { extractForkMetadata, isForkMetadata, ownSessionRows, forkParentKeyOf } from "./forks.ts";
import {
  sessionBrowserTargetOf,
  NODE_BROWSER_UNSUPPORTED,
  isScreencastUnsupported,
  screencastUnsupportedMessage,
} from "./browser-target.ts";
import type { Session, Methods } from "./session.ts";
export function browserMethods(
  gateway: Session["connection"]["gateway"],
): Methods<"browserView" | "browserInput" | "browserEvents" | "browserUpload"> {
  return {
    async browserView(settings, sessionId, { width, height, except }) {
      const g = await gateway(settings).catch((error: unknown) => {
        if (error instanceof Error && error.message === "not_configured") return null;
        throw error;
      });
      if (!g) return null;
      const historyResult = await g.client.request<{
        messages?: Record<string, unknown>[];
        sessionInfo?: Record<string, unknown>;
      }>("chat.history", { sessionKey: sessionId, limit: 200 });
      const messages = historyResult.messages ?? [];
      let forkMeta = extractForkMetadata(historyResult.sessionInfo);
      const hasLineageInHistory =
        isForkMetadata(forkMeta) || historyResult.sessionInfo?.forkedFromParent === false;
      let ownMessages = ownSessionRows(messages, forkMeta);
      // Only attach to a gateway tab owned by this session: never post a targetless /screencast
      // request that could attach to (and offer control of) another session's open tab.
      let target = sessionBrowserTargetOf(ownMessages);
      if (target.kind === "host" || isForkMetadata(forkMeta)) {
        let described: { session?: Record<string, unknown> | null } | undefined;
        try {
          described = await g.client.request<{ session?: Record<string, unknown> | null }>(
            "sessions.describe",
            { key: sessionId },
          );
        } catch {
          if (!hasLineageInHistory) {
            return { url: null, pending: true } satisfies BrowserView;
          }
        }
        const describedSession =
          described?.session &&
          typeof described.session === "object" &&
          !Array.isArray(described.session)
            ? described.session
            : undefined;
        if (!hasLineageInHistory && !describedSession) {
          return { url: null, pending: true } satisfies BrowserView;
        }
        forkMeta = extractForkMetadata(historyResult.sessionInfo, describedSession);
        if (isForkMetadata(forkMeta)) {
          const parentKey = forkParentKeyOf(forkMeta);
          const parentMessages = parentKey
            ? await g.client
                .request<{ messages?: Record<string, unknown>[] }>("chat.history", {
                  sessionKey: parentKey,
                  limit: 200,
                })
                .then((r) => r.messages ?? [])
                .catch(() => undefined)
            : undefined;
          ownMessages = ownSessionRows(messages, forkMeta, parentMessages);
          target = sessionBrowserTargetOf(ownMessages);
        }
      }
      if (target.kind === "node") {
        return {
          url: null,
          page: target.url,
          unsupported: NODE_BROWSER_UNSUPPORTED,
        } satisfies BrowserView;
      }
      if (target.kind === "pending") {
        return {
          url: null,
          page: target.url,
          pending: true,
        } satisfies BrowserView;
      }
      if (target.kind !== "host") return null;
      if (target.targetId === except) return { targetId: target.targetId, url: null };
      let screencastUnsupported: string | undefined;
      const view = await g.client
        .request<{ wsPath: string; targetId?: string; url?: string }>("browser.request", {
          method: "POST",
          path: "/screencast",
          target: "host",
          ...(target.profile ? { query: { profile: target.profile } } : {}),
          body: { targetId: target.targetId, maxWidth: width, maxHeight: height, quality: 70 },
        })
        .catch((error: unknown) => {
          if (isScreencastUnsupported(error)) {
            screencastUnsupported = screencastUnsupportedMessage(error);
            return null;
          }
          // Its tabs are cleaned up after a while, or the browser was stopped.
          if (/not running|not found|no such|closed/i.test(String(error))) return null;
          throw error;
        });
      if (screencastUnsupported) {
        return {
          url: null,
          page: target.url,
          profile: target.profile,
          unsupported: screencastUnsupported,
        } satisfies BrowserView;
      }
      if (!view) return null;
      const base = `${settings.url.replace(/\/$/, "")}/`;
      const targetId = view.targetId ?? target.targetId;
      return {
        targetId,
        url: new URL(view.wsPath.replace(/^\//, ""), base).href,
        page: view.url ?? target.url,
        profile: target.profile,
      } satisfies BrowserView;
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
