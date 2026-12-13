import {
  chatFile,
  chatFilePath,
  downloadChatFile,
  fromBase64,
  type ChatSession,
  utf8Encode,
} from "@otter/core/extension-kit";
import { FILE_TIMEOUT_MS } from "./gateway.ts";
import { transcript } from "./transcript.ts";
import { writeTitle, keepTitle } from "./titles.ts";
import { forkEntry } from "./forks.ts";
import type { Session, Methods } from "./session.ts";
export function sessionMethods(
  gateway: Session["connection"]["gateway"],
): Methods<
  "listSkills" | "retitle" | "listSessions" | "readSession" | "readFile" | "fork" | "deleteSession"
> {
  return {
    async listSkills() {
      return [];
    },

    async retitle(settings, sessionId, name) {
      const g = await gateway(settings);
      const title = "title" in name ? name.title : await writeTitle(g, sessionId, name.message);
      if (title) await keepTitle(g, sessionId, title);
      return title;
    },

    async listSessions(settings, limit) {
      const g = await gateway(settings);
      const result = await g.client.request<{ sessions?: Record<string, unknown>[] }>(
        "sessions.list",
        {
          limit,
          includeDerivedTitles: true,
          includeLastMessage: true,
          excludeCron: true,
          excludeSubagents: true,
          excludeSystem: true,
        },
      );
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
    },

    async readSession(settings, sessionId) {
      const g = await gateway(settings);
      const result = await g.client.request<{ messages?: Record<string, unknown>[] }>(
        "chat.history",
        { sessionKey: sessionId, limit: 500 },
      );
      return transcript(result.messages ?? []);
    },

    async readFile(settings, sessionId, href) {
      if (!sessionId) throw new Error("Open the image from its OpenClaw chat.");
      const g = await gateway(settings);
      if (href.startsWith("otter-artifact:")) {
        const result = await g.client.request<{
          artifact: { title: string; mimeType?: string };
          data?: string;
          encoding?: string;
          url?: string;
        }>(
          "artifacts.download",
          {
            sessionKey: sessionId,
            artifactId: decodeURIComponent(href.slice("otter-artifact:".length)),
          },
          { timeoutMs: FILE_TIMEOUT_MS },
        );
        if (result.encoding === "base64" && result.data)
          return chatFile(result.artifact.title, fromBase64(result.data), result.artifact.mimeType);
        if (result.url) {
          const base = `${settings.url.replace(/^ws/i, "http").replace(/\/$/, "")}/`;
          const file = await downloadChatFile(new URL(result.url.replace(/^\//, ""), base).href);
          return {
            ...file,
            name: result.artifact.title,
            mimeType: result.artifact.mimeType || file.mimeType,
          };
        }
        throw new Error("OpenClaw hasn't made this image available to download.");
      }
      const path = chatFilePath(href);
      if (/\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i.test(path)) {
        const ref = encodeURIComponent(path.split("/").pop() || "image");
        const result = await g.client.request<{
          assets: { content?: string; mimeType?: string; error?: string }[];
        }>("sessions.files.assets", { sessionKey: sessionId, path, refs: [ref] });
        const asset = result.assets[0];
        if (asset?.content !== undefined)
          return chatFile(
            path.split("/").pop() || "Image",
            fromBase64(asset.content),
            asset.mimeType,
          );
        throw new Error("OpenClaw couldn't read this image. Ask it to attach the image directly.");
      }
      // The gateway serves only files in the agent's workspace: one it wrote
      // elsewhere on its machine (/tmp, say) can't be read from here.
      const unreadable =
        "This file is outside the agent's workspace on the OpenClaw machine. Ask it to save the file in its workspace, or attach it.";
      const result = await g.client
        .request<{
          file?: { name?: string; content?: string; contentEncoding?: string; mimeType?: string };
          reason?: string;
        }>("sessions.files.get", { sessionKey: sessionId, path })
        .catch((error: unknown) => {
          throw /not found|outside/i.test(String(error)) ? new Error(unreadable) : error;
        });
      // It shares only images and text, up to 256 KB: the Otter plugin sends the rest (a PDF).
      if (result.file && result.file.content === undefined) {
        const whole = await g.client
          .request<{ file: { name: string; content: string } }>(
            "otter.files.get",
            {
              sessionKey: sessionId,
              path,
            },
            { timeoutMs: FILE_TIMEOUT_MS },
          )
          .catch((error: unknown) => {
            throw /unknown method/i.test(String(error))
              ? new Error(
                  "To open this file, update the Otter plugin on the OpenClaw gateway: openclaw plugins update @otterware/openclaw-otter",
                )
              : /not found|outside/i.test(String(error))
                ? new Error(unreadable)
                : error;
          });
        return chatFile(whole.file.name, fromBase64(whole.file.content), result.file.mimeType);
      }
      if (result.file?.content === undefined) throw new Error(unreadable);
      const bytes =
        result.file.contentEncoding === "base64"
          ? fromBase64(result.file.content)
          : utf8Encode(result.file.content);
      return chatFile(
        result.file.name || path.split("/").pop() || "Image",
        bytes,
        result.file.mimeType,
      );
    },

    async fork(settings, sessionId, before) {
      const g = await gateway(settings);
      if (!before) {
        const copy = await g.client.request<{ key: string }>("sessions.create", {
          agentId: sessionId.match(/^agent:([^:]+):/)?.[1],
          parentSessionKey: sessionId,
          fork: true,
        });
        return copy.key;
      }
      const result = await g.client.request<{ messages?: Record<string, unknown>[] }>(
        "chat.history",
        { sessionKey: sessionId, limit: 500 },
      );
      const entryId = forkEntry(result.messages ?? [], before);
      if (!entryId) throw new Error("OpenClaw doesn't have this message any more.");
      const forked = await g.client.request<{ sessionKey: string }>("sessions.fork", {
        sessionKey: sessionId,
        entryId,
      });
      return forked.sessionKey;
    },

    async deleteSession(settings, sessionId) {
      const g = await gateway(settings);
      await g.client.request("sessions.delete", { key: sessionId });
    },
  };
}
