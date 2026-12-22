import * as S from "effect/Schema";
import * as Option from "effect/Option";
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
  attempt,
  evaluate,
  readAttachment,
  TextStream,
  toBase64,
} from "@otter/core/extension-kit";
import type { AgentType, ChatProvider, ProviderModel, Skill } from "@otter/core/extension-kit";
import { CLAUDE_DEFAULTS, type ClaudeSettings } from "./settings.ts";
import { type Sessions, type Session } from "./session.ts";
import { claudeVersion, probe } from "./probe.ts";
import { claudeBinary, loadClaudeSdk } from "./sdk.ts";
import { openSession, armIdle, closeSession } from "./sessions.ts";
import { permissionMode } from "./permissions.ts";
import { chatHistory } from "./history.ts";

const missingBinary = S.Struct({ code: S.Literal("ENOENT") });
const isMissingBinary = S.is(missingBinary);
const sessionList = S.Array(
  S.Struct({
    sessionId: S.String,
    customTitle: S.optional(S.NullOr(S.String)),
    summary: S.String.pipe(
      S.catchDecoding(() => Effect.succeed(Option.some(""))),
      S.withDecodingDefault(Effect.succeed("")),
    ),
    lastModified: S.Finite.pipe(
      S.catchDecoding(() => Effect.succeed(Option.some(0))),
      S.withDecodingDefault(Effect.succeed(0)),
    ),
    firstPrompt: S.optional(S.NullOr(S.String)),
  }),
);
const readSessionList = S.decodeUnknownEffect(sessionList);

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
  const starting = new Map<string, Deferred.Deferred<void>>();
  const turnsByRequest = new Map<string, Session>();
  let knownSkills: Skill[] = [];

  return {
    checkStatus(settings) {
      return activity.owned(
        Effect.gen(function* () {
          const base = {
            models: [] as ProviderModel[],
            model: settings.model || null,
            sessions: true,
          };
          yield* ensureShellPath();
          const checked = yield* Effect.result(claudeVersion(settings, activity));
          if (checked._tag === "Failure") {
            const missing = isMissingBinary(checked.failure);
            return {
              ...base,
              installed: !missing,
              version: null,
              status: "error" as const,
              auth: { status: "unknown" as const },
              message: missing
                ? `Claude Code CLI (\`${claudeBinary(settings)}\`) was not found. Install it or set the binary path.`
                : "Claude Code CLI is installed but failed to run.",
            };
          }
          const version = checked.success;
          const answer = yield* Effect.result(
            probe(settings).pipe(Effect.scoped, Effect.timeout(PROBE_TIMEOUT_MS)),
          );
          if (answer._tag === "Success") {
            const result = answer.success;
            knownSkills = result.skills;
            return {
              ...base,
              installed: true,
              version: version || null,
              status: "ready" as const,
              models: result.models,
              auth: {
                status: "authenticated" as const,
                ...(result.auth ? { label: result.auth } : {}),
                ...(result.email ? { email: result.email } : {}),
              },
            };
          } else {
            const error = answer.failure;
            logger.info("agent", "claude probe failed", { error: String(error) });
            return {
              ...base,
              installed: true,
              version: version || null,
              status: "warning" as const,
              auth: { status: "unknown" as const },
              message: "Could not verify Claude authentication. Run `claude` and log in.",
            };
          }
        }),
      );
    },

    sendTurn(turn, settings, emit) {
      return activity.owned(
        Effect.suspend(() => {
          const { requestId } = turn;
          const cancelled = Deferred.makeUnsafe<void>();
          starting.set(requestId, cancelled);
          const send = Effect.scoped(
            Effect.gen(function* () {
              // T3 Code: images as base64 blocks, then the text with every
              // attachment's path (Claude reads documents itself). Text last so a
              // /skill command still expands.
              const attached = turn.attachments ?? [];
              const images = yield* Effect.forEach(
                attached.filter((a) => a.kind === "image" && CLAUDE_IMAGE_TYPES.has(a.mime)),
                (a) =>
                  readAttachment(a).pipe(
                    Effect.map((bytes) => ({
                      type: "image" as const,
                      source: {
                        type: "base64" as const,
                        media_type: a.mime,
                        data: toBase64(bytes),
                      },
                    })),
                  ),
                { concurrency: "unbounded" },
              );
              const opened = yield* Effect.result(
                openSession(sessions, settings, turn.sessionId, activity),
              );
              if (opened._tag === "Failure") {
                const error = opened.failure;
                logger.info("agent", "claude session failed", {
                  error: String(error),
                });
                return emit({ requestId, type: "error", message: "not_installed" });
              }
              const session = opened.success;
              yield* Effect.addFinalizer((exit) =>
                Effect.sync(() => {
                  turnsByRequest.delete(requestId);
                  if (exit._tag === "Failure") closeSession(sessions, session);
                  if (session.turn?.requestId === requestId) session.turn = null;
                  if (!session.closed) armIdle(sessions, session);
                }),
              );
              if (session.sessionId !== turn.sessionId)
                emit({ requestId, type: "session", sessionId: session.sessionId });
              session.idleTimer?.interruptUnsafe();

              if (session.mode !== settings.runtimeMode) {
                session.mode = settings.runtimeMode;
                yield* attempt(() =>
                  session.query.setPermissionMode(permissionMode(session.mode)),
                ).pipe(Effect.ignore);
              }
              if (session.model !== settings.model) {
                session.model = settings.model;
                yield* attempt(() => session.query.setModel(session.model || undefined)).pipe(
                  Effect.ignore,
                );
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
                  if (session.turn?.requestId === requestId) session.turn = null;
                  Deferred.doneUnsafe(finished, Effect.void);
                },
              };
              starting.delete(requestId);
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
              yield* Deferred.await(finished);
            }),
          );
          return Effect.raceFirst(
            send,
            Deferred.await(cancelled).pipe(
              Effect.tap(() =>
                Effect.sync(() => emit({ requestId, type: "error", message: "cancelled" })),
              ),
            ),
          ).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                starting.delete(requestId);
              }),
            ),
          );
        }),
      );
    },

    steer(requestId, input) {
      return evaluate(() => {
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
      });
    },

    cancel(requestId) {
      const pending = starting.get(requestId);
      if (pending) {
        Deferred.doneUnsafe(pending, Effect.void);
        return;
      }
      const session = turnsByRequest.get(requestId);
      if (session) closeSession(sessions, session);
    },

    respondApproval(requestId, approvalId, decision) {
      return Effect.sync(() => {
        const pending = turnsByRequest.get(requestId)?.turn?.approvals.get(approvalId);
        if (pending) Deferred.doneUnsafe(pending, Effect.succeed(decision));
      });
    },

    listSkills() {
      return Effect.succeed(knownSkills);
    },

    listSessions(_settings, limit) {
      return activity.owned(
        Effect.gen(function* () {
          const { listSessions } = yield* attempt(loadClaudeSdk);
          const dir = yield* agentWorkspace;
          const result = yield* attempt(() => listSessions({ dir, limit }));
          const sessionsInfo = yield* readSessionList(result);
          return sessionsInfo.map((s) => ({
            id: s.sessionId,
            title: s.customTitle ?? (s.summary || null),
            source: "claude",
            lastActive: s.lastModified,
            messageCount: 1,
            preview: s.firstPrompt ?? null,
          }));
        }),
      );
    },

    readSession(_settings, sessionId) {
      return activity.owned(
        Effect.gen(function* () {
          const { getSessionMessages } = yield* attempt(loadClaudeSdk);
          const dir = yield* agentWorkspace;
          const messages = yield* attempt(() => getSessionMessages(sessionId, { dir }));
          return yield* evaluate(() => chatHistory(messages));
        }),
      );
    },

    readFile: (_settings, _sessionId, href) => activity.owned(readAgentFile(href)),

    deleteSession(_settings, sessionId) {
      return activity.owned(
        Effect.gen(function* () {
          const live = sessions.get(sessionId);
          if (live) closeSession(sessions, live);
          const { deleteSession } = yield* attempt(loadClaudeSdk);
          const dir = yield* agentWorkspace;
          yield* attempt(() => deleteSession(sessionId, { dir })).pipe(Effect.uninterruptible);
        }),
      );
    },

    shutdown() {
      for (const session of sessions.values()) closeSession(sessions, session);
      activity.close();
    },
  };
}
