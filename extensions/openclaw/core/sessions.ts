import { readableRows, historySchema, sessionsSchema } from "./rows.ts";
import { read, FILE_TIMEOUT_MS } from "./gateway.ts";
import { z } from "zod";
import * as Effect from "effect/Effect";
import {
  attempt,
  evaluate,
  chatFile,
  chatFilePath,
  downloadChatFile,
  fromBase64,
  type ChatSession,
  utf8Encode,
} from "@otter/core/extension-kit";
import { transcript } from "./transcript.ts";
import { writeTitle, keepTitle } from "./titles.ts";
import { forkEntry } from "./forks.ts";
import type { Session, Methods } from "./session.ts";

const optionalString = z.string().optional().catch(undefined);

export function sessionMethods(
  gateway: Session["connection"]["gateway"],
): Methods<
  "listSkills" | "retitle" | "listSessions" | "readSession" | "readFile" | "fork" | "deleteSession"
> {
  return {
    listSkills: () => Effect.runPromise(Effect.succeed([])),

    retitle(settings, sessionId, name) {
      return Effect.runPromise(
        Effect.gen(function* () {
          const g = yield* gateway(settings);
          const title =
            "title" in name ? name.title : yield* writeTitle(g, sessionId, name.message);
          if (title) yield* keepTitle(g, sessionId, title);
          return title;
        }),
      );
    },

    listSessions(settings, limit) {
      return Effect.runPromise(
        Effect.gen(function* () {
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
            .pipe(read(sessionsSchema));
          return (result.sessions ?? []).map((s): ChatSession => ({
            id: String(s.key),
            title:
              String(s.derivedTitle ?? s.displayName ?? s.label ?? "") ||
              (s.isMain ? "Main chat" : null),
            source: String(s.agentId ?? "openclaw"),
            lastActive: Number(s.updatedAt) || 0,
            messageCount: s.lastMessagePreview ? 1 : 0,
            preview: s.lastMessagePreview ? String(s.lastMessagePreview) : null,
          }));
        }),
      );
    },

    readSession(settings, sessionId) {
      return Effect.runPromise(
        Effect.gen(function* () {
          const g = yield* gateway(settings);
          const result = yield* g.client
            .request("chat.history", { sessionKey: sessionId, limit: 500 })
            .pipe(read(historySchema));
          return transcript(result.messages ?? []);
        }),
      );
    },

    readFile(settings, sessionId, href) {
      return Effect.runPromise(
        Effect.gen(function* () {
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
              .pipe(
                read(
                  z.object({
                    artifact: z.object({
                      title: z.string(),
                      mimeType: optionalString,
                    }),
                    data: optionalString,
                    encoding: optionalString,
                    url: optionalString,
                  }),
                ),
              );
            if (result.encoding === "base64" && result.data)
              return yield* evaluate(() =>
                chatFile(result.artifact.title, fromBase64(result.data!), result.artifact.mimeType),
              );
            if (result.url) {
              const base = `${settings.url.replace(/^ws/i, "http").replace(/\/$/, "")}/`;
              const file = yield* attempt(() =>
                downloadChatFile(new URL(result.url!.replace(/^\//, ""), base).href),
              );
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
              .pipe(
                read(
                  z.object({
                    assets: readableRows(
                      z.object({
                        content: optionalString,
                        mimeType: optionalString,
                        error: optionalString,
                      }),
                    ),
                  }),
                ),
              );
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
            .pipe(
              read(
                z.object({
                  file: z
                    .object({
                      name: optionalString,
                      content: optionalString,
                      contentEncoding: optionalString,
                      mimeType: optionalString,
                    })
                    .optional()
                    .catch(undefined),
                  reason: optionalString,
                }),
              ),
            )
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
              .pipe(read(z.object({ file: z.object({ name: z.string(), content: z.string() }) })))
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
        }),
      );
    },

    fork(settings, sessionId, before) {
      return Effect.runPromise(
        Effect.gen(function* () {
          const g = yield* gateway(settings);
          if (!before) {
            const copy = yield* g.client
              .request("sessions.create", {
                agentId: sessionId.match(/^agent:([^:]+):/)?.[1],
                parentSessionKey: sessionId,
                fork: true,
              })
              .pipe(read(z.object({ key: z.string() })));
            return copy.key;
          }
          const result = yield* g.client
            .request("chat.history", { sessionKey: sessionId, limit: 500 })
            .pipe(read(historySchema));
          const entryId = forkEntry(result.messages ?? [], before);
          if (!entryId)
            return yield* Effect.fail(new Error("OpenClaw doesn't have this message any more."));
          const forked = yield* g.client
            .request("sessions.fork", {
              sessionKey: sessionId,
              entryId,
            })
            .pipe(read(z.object({ sessionKey: z.string() })));
          return forked.sessionKey;
        }),
      );
    },

    deleteSession(settings, sessionId) {
      return Effect.runPromise(
        Effect.gen(function* () {
          const g = yield* gateway(settings);
          yield* g.client.request("sessions.delete", { key: sessionId });
        }),
      );
    },
  };
}
