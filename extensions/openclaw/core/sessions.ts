import { DELIVERED_BACKLOG_MS, deliveredSince } from "./deliveries.ts";
import { isYours, optionalString } from "./rows.ts";
import * as Option from "effect/Option";
import * as S from "effect/Schema";
import { readableItems } from "@otter/shared/schema";
import { read, readChatHistory, readSessions, FILE_TIMEOUT_MS } from "./gateway.ts";

import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import {
  evaluate,
  chatFile,
  chatFilePath,
  downloadChatFile,
  fromBase64,
  type ChatSession,
  utf8Encode,
} from "@otter/core/extension-kit";
import { runOf, transcript } from "./transcript.ts";
import { writeTitle, keepTitle, sessionTitle } from "./titles.ts";
import { forkEntry } from "./forks.ts";
import type { Session, Methods } from "./session.ts";

const readArtifact = read(
  S.Struct({
    artifact: S.Struct({
      title: S.String,
      mimeType: optionalString,
    }),
    data: optionalString,
    encoding: optionalString,
    url: optionalString,
  }),
);

const readAssets = read(
  S.Struct({
    assets: readableItems(
      S.Struct({
        content: optionalString,
        mimeType: optionalString,
        error: optionalString,
      }),
    ),
  }),
);

const readFile = read(
  S.Struct({
    file: S.optional(
      S.Struct({
        name: optionalString,
        content: optionalString,
        contentEncoding: optionalString,
        mimeType: optionalString,
      }),
    ).pipe(S.catchDecoding(() => Effect.succeed(Option.some(undefined)))),
    reason: optionalString,
  }),
);

const readTextFile = read(S.Struct({ file: S.Struct({ name: S.String, content: S.String }) }));

const readCopy = read(S.Struct({ key: S.String }));

const readFork = read(S.Struct({ sessionKey: S.String }));

export function sessionMethods(
  gateway: Session["connection"]["gateway"],
): Methods<
  "listSkills" | "retitle" | "listSessions" | "readSession" | "readFile" | "fork" | "deleteSession"
> {
  return {
    listSkills: () => Effect.succeed([]),

    retitle(settings, sessionId, name) {
      return Effect.gen(function* () {
        const g = yield* gateway(settings);
        const title = "title" in name ? name.title : yield* writeTitle(g, sessionId, name.message);
        if (title) yield* keepTitle(g, sessionId, title);
        return title;
      });
    },

    listSessions(settings, limit) {
      return Effect.gen(function* () {
        const g = yield* gateway(settings);
        const result = yield* g.client
          .request("sessions.list", {
            limit,
            includeDerivedTitles: true,
            includeLastMessage: true,
            excludeCron: true,
            excludeSubagents: true,
            excludeSystem: true,
          })
          .pipe(readSessions);
        return (result.sessions ?? []).map((s): ChatSession => ({
          id: String(s.key),
          title:
            sessionTitle(s, ["derivedTitle", "displayName", "label"]) ??
            (s.isMain ? "Main chat" : null),
          source: String(s.agentId ?? "openclaw"),
          lastActive: Number(s.updatedAt) || 0,
          messageCount: s.lastMessagePreview ? 1 : 0,
          preview: s.lastMessagePreview ? String(s.lastMessagePreview) : null,
        }));
      });
    },

    readSession(settings, sessionId) {
      return Effect.gen(function* () {
        const g = yield* gateway(settings);
        const { messages, sessionInfo } = yield* g.client
          .request("chat.history", { sessionKey: sessionId, limit: 500 })
          .pipe(readChatHistory);
        const rows = messages ?? [];
        const yours = new Set(rows.filter(isYours).map(runOf));
        const going = (sessionInfo?.activeRunIds ?? []).filter((run) => !yours.has(run));
        const recent = (yield* Clock.currentTimeMillis) - DELIVERED_BACKLOG_MS;
        // Runs you didn't start that still go, and what was just delivered, come as turns of their
        // own once the chat is watched.
        const comes = new Set<unknown>([...going, ...deliveredSince(rows, recent)]);
        return transcript(
          rows.filter((row) => !comes.has(runOf(row))),
          sessionId,
        );
      });
    },

    readFile(settings, sessionId, href) {
      return Effect.gen(function* () {
        if (!sessionId)
          return yield* Effect.fail(new Error("Open the image from its OpenClaw chat."));
        const g = yield* gateway(settings);
        if (href.startsWith("otter-artifact:")) {
          const result = yield* g.client
            .request(
              "artifacts.download",
              {
                sessionKey: sessionId,
                artifactId: yield* evaluate(() =>
                  decodeURIComponent(href.slice("otter-artifact:".length)),
                ),
              },
              { timeoutMs: FILE_TIMEOUT_MS },
            )
            .pipe(readArtifact);
          if (result.encoding === "base64" && result.data)
            return yield* evaluate(() =>
              chatFile(result.artifact.title, fromBase64(result.data!), result.artifact.mimeType),
            );
          if (result.url) {
            const base = `${settings.url.replace(/^ws/i, "http").replace(/\/$/, "")}/`;
            const file = yield* evaluate(
              () => new URL(result.url!.replace(/^\//, ""), base).href,
            ).pipe(Effect.flatMap(downloadChatFile));
            return {
              ...file,
              name: result.artifact.title,
              mimeType: result.artifact.mimeType || file.mimeType,
            };
          }
          return yield* Effect.fail(
            new Error("OpenClaw hasn't made this image available to download."),
          );
        }
        const path = yield* evaluate(() => chatFilePath(href));
        if (/\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i.test(path)) {
          const ref = encodeURIComponent(path.split("/").pop() || "image");
          const result = yield* g.client
            .request("sessions.files.assets", { sessionKey: sessionId, path, refs: [ref] })
            .pipe(readAssets);
          const asset = result.assets[0];
          if (asset?.content !== undefined)
            return yield* evaluate(() =>
              chatFile(
                path.split("/").pop() || "Image",
                fromBase64(asset.content!),
                asset.mimeType,
              ),
            );
          return yield* Effect.fail(
            new Error("OpenClaw couldn't read this image. Ask it to attach the image directly."),
          );
        }
        // The gateway serves only files in the agent's workspace: one it wrote
        // elsewhere on its machine (/tmp, say) can't be read from here.
        const unreadable =
          "This file is outside the agent's workspace on the OpenClaw machine. Ask it to save the file in its workspace, or attach it.";
        const result = yield* g.client
          .request("sessions.files.get", { sessionKey: sessionId, path })
          .pipe(readFile)
          .pipe(
            Effect.mapError((error) =>
              /not found|outside/i.test(String(error)) ? new Error(unreadable) : error,
            ),
          );
        // It shares only images and text, up to 256 KB: the Otter plugin sends the rest (a PDF).
        if (result.file && result.file.content === undefined) {
          const whole = yield* g.client
            .request(
              "otter.files.get",
              {
                sessionKey: sessionId,
                path,
              },
              { timeoutMs: FILE_TIMEOUT_MS },
            )
            .pipe(readTextFile)
            .pipe(
              Effect.mapError((error) =>
                /unknown method/i.test(String(error))
                  ? new Error(
                      "To open this file, update the Otter plugin on the OpenClaw gateway: openclaw plugins update @otterware/openclaw-otter",
                    )
                  : /not found|outside/i.test(String(error))
                    ? new Error(unreadable)
                    : error,
              ),
            );
          return yield* evaluate(() =>
            chatFile(whole.file.name, fromBase64(whole.file.content), result.file?.mimeType),
          );
        }
        if (result.file?.content === undefined) return yield* Effect.fail(new Error(unreadable));
        const { content, contentEncoding, name, mimeType } = result.file;
        return yield* evaluate(() =>
          chatFile(
            name || path.split("/").pop() || "Image",
            contentEncoding === "base64" ? fromBase64(content) : utf8Encode(content),
            mimeType,
          ),
        );
      });
    },

    fork(settings, sessionId, before) {
      return Effect.gen(function* () {
        const g = yield* gateway(settings);
        if (!before) {
          const copy = yield* g.client
            .request("sessions.create", {
              agentId: sessionId.match(/^agent:([^:]+):/)?.[1],
              parentSessionKey: sessionId,
              fork: true,
            })
            .pipe(readCopy);
          return copy.key;
        }
        const result = yield* g.client
          .request("chat.history", { sessionKey: sessionId, limit: 500 })
          .pipe(readChatHistory);
        const entryId = forkEntry(result.messages ?? [], before);
        if (!entryId)
          return yield* Effect.fail(new Error("OpenClaw doesn't have this message any more."));
        const forked = yield* g.client
          .request("sessions.fork", {
            sessionKey: sessionId,
            entryId,
          })
          .pipe(readFork);
        return forked.sessionKey;
      });
    },

    deleteSession(settings, sessionId) {
      return Effect.gen(function* () {
        const g = yield* gateway(settings);
        yield* g.client.request("sessions.delete", { key: sessionId });
      });
    },
  };
}
