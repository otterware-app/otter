import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import {
  agentWorkspace,
  ensureShellPath,
  logger,
  readAgentFile,
  withAttachmentPaths,
} from "@otter/otter-desktop/extension-kit";
import {
  agentActivity,
  TOOL_OUTPUT_CHARS,
  claudeStep,
  readAttachment,
  TextStream,
  toBase64,
} from "@otter/core/extension-kit";
import type {
  AgentType,
  ChatProvider,
  ChatSession,
  ChatSessionMessage,
  ProviderModel,
  Skill,
} from "@otter/core/extension-kit";
import { CLAUDE_DEFAULTS, type ClaudeSettings } from "./settings.ts";
import { type Sessions, type Session } from "./session.ts";
import { claudeVersion, probe } from "./probe.ts";
import { claudeBinary, loadClaudeSdk } from "./sdk.ts";
import { openSession, armIdle, closeSession } from "./sessions.ts";
import { permissionMode } from "./permissions.ts";
import { resultText } from "./messages.ts";

const PROBE_TIMEOUT_MS = 25_000;

const CLAUDE_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export const claudeAgent: AgentType<ClaudeSettings> = {
  kind: "claude",
  displayName: "Claude",
  defaults: CLAUDE_DEFAULTS,
  fields: {
    enabled: "boolean",
    binaryPath: "string",
    homePath: "string",
    model: "string",
    reasoningEffort: "string",
    serviceTier: "string",
    runtimeMode: "runtimeMode",
  },
  deviceFields: ["binaryPath", "homePath"],
  restartFields: ["binaryPath", "homePath"],
  create: createClaude,
};

/** One Claude agent: its own sessions, as it may run another binary or account (`homePath`). */
export function createClaude(): ChatProvider<ClaudeSettings> {
  const activity = agentActivity();
  const sessions: Sessions = new Map();
  const turnsByRequest = new Map<string, Session>();
  let knownSkills: Skill[] = [];

  return {
    async checkStatus(settings) {
      const base = {
        models: [] as ProviderModel[],
        model: settings.model || null,
        sessions: true,
      };
      await ensureShellPath();
      let version: string;
      try {
        version = await claudeVersion(settings, activity.signal);
      } catch (error) {
        const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
        return {
          ...base,
          installed: !missing,
          version: null,
          status: "error",
          auth: { status: "unknown" },
          message: missing
            ? `Claude Code CLI (\`${claudeBinary(settings)}\`) was not found. Install it or set the binary path.`
            : "Claude Code CLI is installed but failed to run.",
        };
      }
      try {
        const result = await Effect.runPromise(
          probe(settings).pipe(Effect.scoped, Effect.timeout(PROBE_TIMEOUT_MS)),
          { signal: activity.signal },
        );
        knownSkills = result.skills;
        return {
          ...base,
          installed: true,
          version: version || null,
          status: "ready",
          models: result.models,
          auth: {
            status: "authenticated",
            ...(result.auth ? { label: result.auth } : {}),
            ...(result.email ? { email: result.email } : {}),
          },
        };
      } catch (error) {
        logger.info("agent", "claude probe failed", { error: String(error) });
        return {
          ...base,
          installed: true,
          version: version || null,
          status: "warning",
          auth: { status: "unknown" },
          message: "Could not verify Claude authentication. Run `claude` and log in.",
        };
      }
    },

    async sendTurn(turn, settings, emit) {
      const { requestId } = turn;
      // T3 Code: images as base64 blocks, then the text with every
      // attachment's path (Claude reads documents itself). Text last so a
      // /skill command still expands.
      const attached = turn.attachments ?? [];
      const images = await Promise.all(
        attached
          .filter((a) => a.kind === "image" && CLAUDE_IMAGE_TYPES.has(a.mime))
          .map(async (a) => ({
            type: "image" as const,
            source: {
              type: "base64" as const,
              media_type: a.mime,
              data: toBase64(await readAttachment(a)),
            },
          })),
      );
      let session: Session;
      try {
        session = await openSession(sessions, settings, turn.sessionId, activity);
      } catch (error) {
        logger.info("agent", "claude session failed", {
          error: String(error),
        });
        return emit({ requestId, type: "error", message: "not_installed" });
      }
      if (session.sessionId !== turn.sessionId)
        emit({ requestId, type: "session", sessionId: session.sessionId });
      session.idleTimer?.interruptUnsafe();

      if (session.mode !== settings.runtimeMode) {
        session.mode = settings.runtimeMode;
        await session.query.setPermissionMode(permissionMode(session.mode)).catch(() => {});
      }
      if (session.model !== settings.model) {
        session.model = settings.model;
        await session.query.setModel(session.model || undefined).catch(() => {});
      }

      if (session.closed || activity.closed)
        return emit({ requestId, type: "error", message: "cancelled" });
      const finished = Deferred.makeUnsafe<void>();
      session.turn = {
        requestId,
        emit,
        text: new TextStream(requestId, emit),
        approvals: new Map(),
        steers: 0,
        settle: null,
        finish: () => {
          Deferred.doneUnsafe(finished, Effect.void);
        },
      };
      turnsByRequest.set(requestId, session);
      const text = turn.skill
        ? `/${turn.skill.name}${turn.input ? ` ${turn.input}` : ""}`
        : turn.input;
      session.prompts.push({
        type: "user",
        parent_tool_use_id: null,
        message: {
          role: "user",
          content: [...images, { type: "text", text: withAttachmentPaths(text, attached) }],
        },
      } as SDKUserMessage);
      try {
        await Effect.runPromise(Deferred.await(finished));
      } finally {
        turnsByRequest.delete(requestId);
        if (session.turn?.requestId === requestId) session.turn = null;
        if (!session.closed) armIdle(sessions, session);
      }
    },

    async steer(requestId, input) {
      const session = turnsByRequest.get(requestId);
      if (!session || session.closed || session.turn?.requestId !== requestId) return false;
      session.turn.steers += 1;
      session.prompts.push({
        type: "user",
        priority: "now",
        parent_tool_use_id: null,
        message: { role: "user", content: [{ type: "text", text: input }] },
      } as SDKUserMessage);
      return true;
    },

    cancel(requestId) {
      const session = turnsByRequest.get(requestId);
      if (session) closeSession(sessions, session);
    },

    async respondApproval(requestId, approvalId, decision) {
      const pending = turnsByRequest.get(requestId)?.turn?.approvals.get(approvalId);
      if (pending) Deferred.doneUnsafe(pending, Effect.succeed(decision));
    },

    async listSkills() {
      return knownSkills;
    },

    async listSessions(_settings, limit): Promise<ChatSession[]> {
      const { listSessions: sdkListSessions } = await loadClaudeSdk();
      const sessionsInfo = await sdkListSessions({
        dir: await agentWorkspace(),
        limit,
      });
      return sessionsInfo.map((s) => ({
        id: s.sessionId,
        title: s.customTitle ?? (s.summary || null),
        source: "claude",
        lastActive: s.lastModified,
        messageCount: 1,
        preview: s.firstPrompt ?? null,
      }));
    },

    async readSession(_settings, sessionId): Promise<ChatSessionMessage[]> {
      const { getSessionMessages } = await loadClaudeSdk();
      const messages = await getSessionMessages(sessionId, {
        dir: await agentWorkspace(),
      });
      const out: ChatSessionMessage[] = [];
      const hidden = new Set<string>();
      for (const m of messages) {
        if (m.parent_tool_use_id) continue;
        const content = (m.message as { content?: unknown })?.content;
        const blocks =
          typeof content === "string"
            ? [{ type: "text", text: content }]
            : Array.isArray(content)
              ? content
              : [];
        for (const block of blocks as {
          type?: string;
          id?: string;
          tool_use_id?: string;
          text?: string;
          name?: string;
          input?: Record<string, unknown>;
          content?: unknown;
        }[]) {
          if (m.type === "user" && block.type === "text" && block.text)
            out.push({ role: "user", text: block.text });
          else if (m.type === "user" && block.type === "tool_result") {
            if (block.tool_use_id && hidden.has(block.tool_use_id)) continue;
            out.push({ role: "tool", text: resultText(block.content).slice(0, TOOL_OUTPUT_CHARS) });
          } else if (m.type === "assistant" && block.type === "text" && block.text)
            out.push({ role: "assistant", text: block.text });
          else if (m.type === "assistant" && block.type === "tool_use" && block.name) {
            const step = claudeStep(block.name, block.input ?? {});
            if (step) out.push({ role: "assistant", text: "", toolCalls: [step] });
            else if (block.id) hidden.add(block.id);
          }
        }
      }
      return out;
    },

    readFile: (_settings, _sessionId, href) => readAgentFile(href),

    async deleteSession(_settings, sessionId) {
      const live = sessions.get(sessionId);
      if (live) closeSession(sessions, live);
      const { deleteSession: sdkDeleteSession } = await loadClaudeSdk();
      await sdkDeleteSession(sessionId, { dir: await agentWorkspace() });
    },

    shutdown() {
      for (const session of sessions.values()) closeSession(sessions, session);
      activity.close();
    },
  };
}
